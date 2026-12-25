// Phase 1 Pages/D1 rate limiting. Server-only; never use a user-provided
// forwarding header. No raw IPs, VIP codes, credentials or session tokens stored.
const LIMITS = Object.freeze({
    vip: 8, quote: 20, checkout: 40, recovery: 40, status: 60
});
const WINDOW_SECONDS = 60;
const TABLE = `CREATE TABLE phase1_rate_limits (
    scope TEXT NOT NULL CHECK(scope IN ('vip','quote','checkout','recovery','status')),
    client_key TEXT NOT NULL CHECK(length(client_key)=64 AND client_key NOT GLOB '*[^0-9a-f]*'),
    expires_at INTEGER NOT NULL CHECK(typeof(expires_at)='integer' AND expires_at>0),
    hits INTEGER NOT NULL CHECK(typeof(hits)='integer' AND hits BETWEEN 1 AND 60),
    PRIMARY KEY(scope,client_key)
)`;
const INDEX = `CREATE INDEX phase1_rate_limits_expiry ON phase1_rate_limits(expires_at)`;
export const RATE_LIMIT_MIGRATION = TABLE + ";\n" + INDEX + ";\n";
const normalized = sql => typeof sql === "string" ? sql.replace(/\s+/g,"").replace(/;$/,"").toLowerCase() : "";

function validConfig(env) {
    return typeof env?.CHAYNOVA_ADMIN_SECRET === "string" &&
        env.CHAYNOVA_ADMIN_SECRET.length > 0 &&
        typeof env.CHAYNOVA_DB?.prepare === "function" &&
        typeof env.CHAYNOVA_DB?.batch === "function";
}

// Read-only: require the exact new table and expiry index, not just a binding.
export async function phase1RateLimiterReady(env) {
    if (!validConfig(env)) return false;
    try {
        const r = await env.CHAYNOVA_DB.prepare(
            "SELECT name,type,sql FROM sqlite_master WHERE name IN ('phase1_rate_limits','phase1_rate_limits_expiry')"
        ).all();
        if (r?.success !== true || !Array.isArray(r.results) || r.results.length !== 2) return false;
        const table = r.results.find(x => x.name === "phase1_rate_limits");
        const index = r.results.find(x => x.name === "phase1_rate_limits_expiry");
        return table?.type === "table" && normalized(table.sql) === normalized(TABLE) &&
            index?.type === "index" && normalized(index.sql) === normalized(INDEX);
    } catch { return false; }
}

function ipv4(ip) {
    const p = ip.split(".");
    if (p.length !== 4 || !p.every(x => /^(0|[1-9][0-9]{0,2})$/.test(x) && Number(x)<=255)) return null;
    return p.join(".");
}

// IPv4 per address; IPv6 per /64 to avoid trivial address rotation.
function clientNetwork(ip) {
    if (typeof ip !== "string" || ip.length > 45 || !/^[0-9a-fA-F:.]+$/.test(ip)) return null;
    if (!ip.includes(":")) { const v = ipv4(ip); return v && "v4:"+v; }
    try {
        const host = new URL("http://["+ip+"]/").hostname.slice(1,-1);
        const halves = host.split("::");
        const left = halves[0] ? halves[0].split(":") : [];
        const right = halves[1] ? halves[1].split(":") : [];
        const p = halves.length===2 ? [...left,...Array(8-left.length-right.length).fill("0"),...right] : left;
        if (p.length!==8 || !p.every(x=>/^[0-9a-f]{1,4}$/.test(x))) return null;
        const n=p.map(x=>parseInt(x,16));
        if (n.slice(0,5).every(x=>x===0) && n[5]===65535) {
            return "v4:"+[n[6]>>8,n[6]&255,n[7]>>8,n[7]&255].join(".");
        }
        // Equal IPv6 /64s share the same bucket, regardless of textual format.
        return "v6:"+n.slice(0,4).map(x=>x.toString(16).padStart(4,"0")).join(":");
    } catch { return null; }
}

async function clientKey(env, network) {
    // Domain-separated HMAC, using the existing server-only admin secret.
    // Rotating that secret resets buckets; no raw IP or secret enters D1.
    const encoder = new TextEncoder();
    const key = await crypto.subtle.importKey("raw",encoder.encode(env.CHAYNOVA_ADMIN_SECRET),{name:"HMAC",hash:"SHA-256"},false,["sign"]);
    const sig = await crypto.subtle.sign("HMAC",key,encoder.encode("CHAYNOVA/PHASE1/RATE-LIMIT/v1\0"+network));
    return Array.from(new Uint8Array(sig),b=>b.toString(16).padStart(2,"0")).join("");
}

const CLEANUP = `DELETE FROM phase1_rate_limits WHERE rowid IN (
    SELECT rowid FROM phase1_rate_limits
    WHERE expires_at<=unixepoch() ORDER BY expires_at LIMIT 16
)`;
// Atomic single-row conditional UPSERT, using the database clock. A full
// bucket cannot be incremented or extended. No read-then-write race.
const TAKE = `INSERT INTO phase1_rate_limits(scope,client_key,expires_at,hits)
VALUES (?1,?2,unixepoch()+?3,1)
ON CONFLICT(scope,client_key) DO UPDATE SET
    hits=CASE WHEN expires_at<=unixepoch() THEN 1 ELSE hits+1 END,
    expires_at=CASE WHEN expires_at<=unixepoch() THEN excluded.expires_at ELSE expires_at END
WHERE expires_at<=unixepoch() OR hits<?4
RETURNING hits`;

export async function takePhase1RateLimit(env, scope, ip) {
    const network=clientNetwork(ip);
    if (!Object.hasOwn(LIMITS,scope) || !network || !await phase1RateLimiterReady(env)) throw new Error("Rate limiter unavailable");
    try {
        const key=await clientKey(env,network);
        const db=env.CHAYNOVA_DB;
        // D1 batch runs these statements atomically; bounded expiry cleanup
        // never touches existing business data or an unexpired bucket.
        const r=await db.batch([db.prepare(CLEANUP),db.prepare(TAKE).bind(scope,key,WINDOW_SECONDS,LIMITS[scope])]);
        if (!Array.isArray(r) || r.length!==2 || r.some(x=>x?.success!==true) || !Array.isArray(r[1].results)) throw new Error();
        if (r[1].results.length===0) return {success:false};
        const hits=r[1].results[0]?.hits;
        if (r[1].results.length!==1 || !Number.isSafeInteger(hits) || hits<1 || hits>LIMITS[scope]) throw new Error();
        return {success:true};
    } catch { throw new Error("Rate limiter unavailable"); }
}
