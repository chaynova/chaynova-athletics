export function validVipDiscountBp(type, bp) {
    return Number.isSafeInteger(bp) &&
        (
            (type === "PRIVATE" && bp === 6633) ||
            (type === "TRAVEL" && bp >= 1 && bp <= 9999)
        );
}

export function vipDiscountBp(type, percent) {
    if (typeof percent !== "number" ||
        !Number.isFinite(percent)) {
        throw new Error("Invalid VIP discount.");
    }

    const bp = Math.round(percent * 100);

    if (Math.abs(percent * 100 - bp) > 0.0000001 ||
        !validVipDiscountBp(type, bp)) {
        throw new Error("Invalid VIP discount.");
    }

    return bp;
}
