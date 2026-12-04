-- Old snapshots did not retain the upstream order. Leave it unknown until a
-- complete category sync; website collection/sync timestamps cannot recover it.
ALTER TABLE "HongguoMember" ADD COLUMN "sourcePosition" INTEGER;
