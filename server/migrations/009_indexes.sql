-- 009: indexes for the two foreign keys that had none.
-- visits.subscription: deleting or changing a subscription (ON DELETE SET NULL) looked through every visit.
-- sales.client: deleting a member (ON DELETE SET NULL) looked through every sale.
CREATE INDEX IF NOT EXISTS visits_subscription ON visits (subscription);
CREATE INDEX IF NOT EXISTS sales_client ON sales (client);
