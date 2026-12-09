-- Local registration now grants immediate access to a private account.
-- Upgrade only ordinary local accounts created under the previous approval
-- policy. Preserve administrators, blocked accounts, external identities and
-- all existing membership metadata, sessions and user-owned content.
-- The migration runner applies this update and its journal entry atomically.
UPDATE flowline_members
SET status = 'member'
WHERE status = 'pending'
  AND EXISTS (
    SELECT 1 FROM flowline_auth_users
    WHERE flowline_auth_users.subject = flowline_members.subject
      AND flowline_auth_users.role = 'user'
  );
