import { json } from "../_shared/purchasing.js";

// Phase 1 TRAVEL deliveries are free and manually arranged by CHAYNOVA.
// The legacy public rate proxy must not become available when checkout opens.
export async function onRequestGet() {
    return json({status:"error", message:"Automated shipping rates are unavailable during Phase 1."},403);
}
