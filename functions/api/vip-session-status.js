import {
    requirePurchasing
} from "../_shared/purchasing.js";

import {
    readSessionToken
} from "../lib/customer-session.mjs";

import {
    restoreVipSession
} from "../lib/vip-session-status.mjs";

import {
    createVipSessionStatusHandler
} from "../lib/vip-session-status-handler.mjs";

export const onRequest=createVipSessionStatusHandler({
    guard: context => requirePurchasing(context.env),
    readToken:readSessionToken,
    restore:restoreVipSession
});
