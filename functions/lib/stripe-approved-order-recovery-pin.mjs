// Temporary, owner-confirmed single-order recovery; no customer address or raw Stripe identifier.
export const APPROVED_RECOVERY_PIN = Object.freeze({
    "base_commit": "d6c359be644d19a3fde2c1c1a681fa3256ccba83",
    "order_id": "a1ee4746-a79a-4553-9f2f-bd702041f441",
    "event_type": "checkout.session.completed",
    "event_created": 1798564516,
    "original_expiry": 1798566039,
    "expected_total_cents": 1620,
    "expected_tax_cents": 0,
    "snapshot_sha256": "c015f831199992f17d353ae66a3a744d4667f295f7afe4f22a4b37460bfd2b60",
    "stripe_session_id_sha256": "663207bf789f418c251169b2ffe2a023932ca0708dc47e13be3c1a9166d3df06",
    "stripe_event_id_sha256": "305b2df20f9aa8ca7c208de475dcd15874555fdb732b46459145114dd3410955",
    "variants": [
        13,
        19,
        28
    ],
    "vip_code_id": 20,
    "vip_discount_percent": 88,
    "owner_confirmed_same_location": true,
    "owner_reported_uncaptured": true,
    "current_intent_requires_server_verification": true,
    "capture_deadline": 1798650916
});
