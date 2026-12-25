import {
    listLocalDeliveryZips,
    hasLocalDeliveryZip,
    addLocalDeliveryZip,
    removeLocalDeliveryZip
} from "./local-delivery-settings.mjs";

const HELP = Object.freeze([
    "DELIVERY/ZIP/LIST",
    "DELIVERY/ZIP/ADD <ZIP>",
    "DELIVERY/ZIP/REMOVE <ZIP>",
    "DELIVERY/ZIP/CHECK <ZIP>",
    "DELIVERY/INFO",
    "DELIVERY/HELP"
]);

export function createAdminDeliveryCommandHandler({
    authorizeAdmin
} = {}) {
    if (typeof authorizeAdmin !== "function") {
        throw Error("Administrator authorizer required");
    }

    return async function handleDeliveryCommand(
        db,
        command,
        requestContext
    ) {
        // This callback must be wired to the trusted
        // existing server-side administrator authentication.
        const allowed = await authorizeAdmin(requestContext);

        if (allowed !== true) {
            throw Error("Administrator authorization required");
        }

        if (typeof command !== "string" ||
            command.length > 100) {
            throw Error("Invalid delivery command");
        }

        const parts = command.trim().split(/\s+/);
        const action = parts[0].toUpperCase();

        const zipCommands = [
            "DELIVERY/ZIP/ADD",
            "DELIVERY/ZIP/REMOVE",
            "DELIVERY/ZIP/CHECK"
        ];

        if (zipCommands.includes(action)) {
            if (parts.length !== 2 ||
                !/^\d{5}$/.test(parts[1])) {
                throw Error("Exactly one five-digit ZIP required");
            }
        } else if (parts.length !== 1) {
            throw Error("Unexpected command arguments");
        }

        switch (action) {
            case "DELIVERY/ZIP/LIST":
                return {
                    status: "success",
                    zip_codes: await listLocalDeliveryZips(db)
                };

            case "DELIVERY/ZIP/ADD":
                return {
                    status: "success",
                    ...await addLocalDeliveryZip(db, parts[1])
                };

            case "DELIVERY/ZIP/REMOVE":
                return {
                    status: "success",
                    ...await removeLocalDeliveryZip(db, parts[1])
                };

            case "DELIVERY/ZIP/CHECK": {
                const local = await hasLocalDeliveryZip(
                    db, parts[1]
                );

                return {
                    status: "success",
                    zip: parts[1],
                    local_delivery: local,
                    proposed_method: local
                        ? "CHAYNOVA_DIRECT"
                        : "USPS_GROUND_ADVANTAGE",
                    address_verification_required: true,
                    usps_eligibility_required: !local,
                    customer_shipping_cents: 0
                };
            }

            case "DELIVERY/INFO":
                return {
                    status: "success",
                    eligible_code_type: "TRAVEL",
                    local_delivery: "CHAYNOVA_DIRECT",
                    distant_delivery: "USPS_GROUND_ADVANTAGE",
                    customer_shipping_cents: 0,
                    shipping_paid_by: "CHAYNOVA",
                    zip_codes: await listLocalDeliveryZips(db)
                };

            case "DELIVERY/HELP":
                return {
                    status: "success",
                    commands: HELP
                };

            default:
                throw Error("Unknown delivery command");
        }
    };
}
