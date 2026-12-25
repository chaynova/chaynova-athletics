export function requiresFinalSale({
    grandOpeningActive,
    discountBp
}) {
    if (
        typeof grandOpeningActive !== "boolean" ||
        !Number.isSafeInteger(discountBp) ||
        discountBp < 0 ||
        discountBp > 10000
    ) {
        throw new Error("Invalid final sale context.");
    }

    // Preserve existing discounted-order requirements
    // and extend protection to all grand opening orders.
    return grandOpeningActive || discountBp > 0;
}

export function validateFinalSaleAcceptance(
    required,
    accepted
) {
    if (typeof required !== "boolean") {
        throw new Error("Invalid final sale requirement.");
    }

    if (required && accepted !== true) {
        throw new Error("Final sale acknowledgment required.");
    }

    return required ? 1 : 0;
}
