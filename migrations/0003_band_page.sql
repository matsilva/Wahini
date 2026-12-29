-- The band page: a short bio, links to the artist's other places on the web,
-- and one photo.
-- `links` is a JSON array of { "label", "url" }, always saved as a whole, so
-- a save can never leave half a list behind. The platform of a link is read
-- from its URL when shown, never stored.
-- `photo_key` is the photo's R2 key; a new photo gets a new key.
ALTER TABLE `profile` ADD COLUMN `bio` text NOT NULL DEFAULT '';
ALTER TABLE `profile` ADD COLUMN `links` text NOT NULL DEFAULT '[]';
ALTER TABLE `profile` ADD COLUMN `photo_key` text;
