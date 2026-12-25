export const VIP_OPENING = Object.freeze({
    start_date: "2026-12-26",
    start_time: "12:00",
    end_date: "2027-01-06",
    end_time: "23:59",
    timezone: "America/New_York",
    final_sale: true,
    public_grand_opening: false
});

export function vipOpeningStatus(
    purchasingEnabled,
    now = new Date()
) {
    const parts = new Intl.DateTimeFormat(
        "en-US", {
            timeZone: VIP_OPENING.timezone,
            year: "numeric",
            month: "2-digit",
            day: "2-digit",
            hour: "2-digit",
            minute: "2-digit",
            hourCycle: "h23"
        }
    ).formatToParts(now);

    const get = type =>
        parts.find(p => p.type === type)?.value;

    const today =
        `${get("year")}-${get("month")}-${get("day")}`;

    const localTime =
        `${get("hour")}:${get("minute")}`;

    const current = `${today}T${localTime}`;

    const start =
        `${VIP_OPENING.start_date}T${VIP_OPENING.start_time}`;

    const end =
        `${VIP_OPENING.end_date}T${VIP_OPENING.end_time}`;

    return {
        ...VIP_OPENING,
        active: purchasingEnabled === true &&
            current >= start &&
            current <= end,
        public_discount_percent: 0,
        allowed_code_type: "TRAVEL",
        free_delivery: true
    };
}
