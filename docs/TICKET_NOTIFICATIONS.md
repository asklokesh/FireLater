# Ticket notifications and watchers

Issues and requests notify people in the app, by email and by Slack direct
message. Services queue an event after their transaction commits; the
`ticket-notifications` worker decides who is told.

| Event | Event type | Recipients |
| --- | --- | --- |
| Created | `issue.created`, `request.submitted` | Requester (confirmation) |
| Created or (re)assigned | `issue.assigned`, `request.assigned` | New assignee, or the group when there is no assignee |
| Public comment | `issue.commented`, `request.commented` | Requester, assignee, watchers |
| Internal comment | `issue.internal_comment`, `request.internal_comment` | Assignee and staff watchers |
| Resolved, closed unresolved, completed, cancelled, reopened | `issue.resolved`, `issue.closed`, `request.completed`, ... | Requester, watchers |
| Approval needed | `approval.pending` | Approver or approver group |
| Approved, rejected | `request.approved`, `request.rejected` | Requester |

- The person who did it is not told, apart from the creation confirmation.
- A recipient needs an active account with `issues:read` / `requests:read` at send time.
- "Staff" means `issues:update` / `requests:update`. A ticket's requester gets internal notes only as its assignee.
- Bulk operations send one summary per recipient.

## Watching

`GET`, `POST` and `DELETE /v1/issues/:id/watch` (same under `/v1/requests`). `POST .../unwatch`
does the same as `DELETE`, for the browser app.

## Preferences

`GET /v1/notifications/preferences` returns the user's preferences and the channels.
`PUT` the same path with `{ eventType, channelId, enabled }`. In-app and email are on by default.

## Templates

Rows in `notification_templates` (event type + `email`, `in_app` or `slack`) override the
defaults in `backend/src/services/ticket-templates.ts`. Variables: `ticket_number`,
`issue_number`, `request_number`, `title`, `status`, `priority`, `actor_name`, `userName`,
`comment`, `url`.

## Email replies

Create an inbound address (`POST /v1/email/configs`). It becomes the Reply-To of ticket
emails, and replies are added as comments by the ticket number in the subject. A reply to an
internal note stays internal. Set `APP_BASE_URL` for the links in messages. Point the mail
provider at `/v1/email/webhook/sendgrid/:tenant` or `/v1/email/webhook/mailgun/:tenant`.
In the web app, notifications are listed under the bell in the header.

## Slack

Add a channel of type `slack`. With `config.botToken`, messages are direct messages (the bot
needs `chat:write` and `users:read.email`). With only `config.webhookUrl` (or
`SLACK_DEFAULT_WEBHOOK_URL`), one line is posted to that shared channel naming the ticket,
the event and the recipients, never a comment or message body.
