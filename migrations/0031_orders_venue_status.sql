-- Lets the kitchen board find orders that are still open (new, preparing, ready)
-- without reading every order ever placed. See /api/staff/orders.
CREATE INDEX IF NOT EXISTS orders_venue_status ON orders (venue, status);
