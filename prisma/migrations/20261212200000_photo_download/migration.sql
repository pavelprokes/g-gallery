-- Per-photo downloads from a guest's selection (photos_top, docs/MCP.md).
-- Purely additive: a new enum value only the archive route writes.

-- AlterEnum
ALTER TYPE "g_gallery"."ActivityType" ADD VALUE 'PHOTO_DOWNLOAD';
