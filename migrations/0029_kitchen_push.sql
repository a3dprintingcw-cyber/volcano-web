-- Kitchen alerts: the kitchen iPad (added to the Home Screen) asks to be woken
-- for every new order, so the alarm sounds even when another app is in front.
CREATE TABLE IF NOT EXISTS kitchen_push (
  endpoint   TEXT PRIMARY KEY,
  venue      TEXT NOT NULL,
  created_at INTEGER NOT NULL
);
