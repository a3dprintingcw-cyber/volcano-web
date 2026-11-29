-- Where an order came from: the website (default) or the phone assistant.
ALTER TABLE orders ADD COLUMN source TEXT NOT NULL DEFAULT 'web';
