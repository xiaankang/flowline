-- Timestamp equality is not a deletion-generation fence: restore and re-delete
-- can occur within one millisecond. Bind permanent deletion to an opaque token.
ALTER TABLE flowline_workspace_trash ADD COLUMN delete_token TEXT NOT NULL DEFAULT '';
UPDATE flowline_workspace_trash SET delete_token=lower(hex(randomblob(16))) WHERE delete_token='';
CREATE UNIQUE INDEX flowline_workspace_trash_token_idx ON flowline_workspace_trash(subject, delete_token);
