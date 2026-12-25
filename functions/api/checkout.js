import {
    requirePurchasing
} from "../_shared/purchasing.js";

import {
    readSessionToken
} from "../lib/customer-session.mjs";

import {
    resolvePaymentMode
} from "../lib/payment-mode.mjs";

import {
    validatePaymentInput,
    authorizeReservedTravelPayment
} from "../lib/travel-payment-authorization.mjs";

import {
    createTravelPaymentHandoff
} from "../lib/travel-payment-handoff.mjs";

import {
    createCheckoutPaymentHandler
} from "../lib/checkout-payment-handler.mjs";

export const onRequest=createCheckoutPaymentHandler({
    guard: context => requirePurchasing(context.env),
    readToken:readSessionToken,
    resolveMode:resolvePaymentMode,
    validateInput:validatePaymentInput,
    authorize:authorizeReservedTravelPayment,
    handoff:createTravelPaymentHandoff()
});
