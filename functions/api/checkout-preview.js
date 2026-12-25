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
    validateCheckoutPreviewInput
} from "../lib/travel-checkout-preview.mjs";

import {
    createTravelCheckoutPreview
} from "../lib/travel-checkout-orchestration.mjs";

import {
    createCheckoutPreviewHandler
} from "../lib/checkout-preview-handler.mjs";

export const onRequestPost=createCheckoutPreviewHandler({
    guard:requirePurchasing,
    readToken:readSessionToken,
    resolveMode:resolvePaymentMode,
    validateInput:validateCheckoutPreviewInput,
    preview:createTravelCheckoutPreview()
});
