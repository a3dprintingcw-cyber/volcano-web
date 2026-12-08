-- The specials now get their own spotlight on the site ("Only today", countdown), so the
-- description is just the dish again. Only rows still carrying the first wording are touched.
UPDATE items SET description = 'Crispy chicken, fries, mac & cheese, lava sauce & volcano sauce' WHERE description = 'Special: crispy chicken, fries, mac & cheese, lava sauce & volcano sauce';
UPDATE items SET description = replace(description, '. Sushi of the day', '') WHERE days != '' AND description LIKE '%. Sushi of the day';
