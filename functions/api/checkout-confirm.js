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
    validateTravelConfirmationInput
} from "../lib/travel-checkout-confirmation.mjs";

import {
    createTravelConfirmationReservation
} from "../lib/travel-confirmation-reservation.mjs";

import {
    createCheckoutConfirmHandler
} from "../lib/checkout-confirm-handler.mjs";

export const onRequestPost=createCheckoutConfirmHandler({
    guard:requirePurchasing,
    readToken:readSessionToken,
    resolveMode:resolvePaymentMode,
    validateInput:validateTravelConfirmationInput,
    reserve:createTravelConfirmationReservation()
});
