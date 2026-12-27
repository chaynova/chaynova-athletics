import {expiredSessionRecovery} from "../lib/expired-session-recovery.mjs";
import {
    readSessionToken
} from "../lib/customer-session.mjs";

import {
    checkoutRecoveryStatus
} from "../lib/checkout-recovery-status.mjs";

import {
    createCheckoutRecoveryHandler
} from "../lib/checkout-recovery-handler.mjs";

export const onRequest=createCheckoutRecoveryHandler({
    readToken:readSessionToken,
    recoverStatus:checkoutRecoveryStatus,
    recoverExpired:expiredSessionRecovery.redeem
});
