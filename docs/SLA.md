# SLA timers

An issue gets `response_due_at` and `resolution_due_at` when it is raised (in the portal, through the API or by email), from the tenant's **default** issue policy and the target for its priority. Under a policy with a calendar, changing the priority recalculates the targets not yet completed, counting from when the issue was raised, using the targets in force at that time. Under a 24x7 policy the due dates stay as they are.

## Business calendars

A calendar is a time zone, weekly working windows and a list of holidays. A policy with a calendar counts working time only; a policy without one runs 24x7.

With Monday to Friday 09:00 to 17:00 in `America/New_York` and an 8 hour resolution target:

| Issue raised | Resolution due |
| --- | --- |
| Friday 16:00 | Monday 16:00 |
| Friday 16:00, Monday is a holiday | Tuesday 16:00 |
| Saturday 10:00 | Monday 17:00 |

Windows and holidays are local wall-clock values, so 09:00 stays 09:00 across daylight saving changes.

Each target also has `businessHoursOnly` (default `true`). Set it to `false` to run that one target around the clock under a policy that has a calendar, for example for critical priority. In the SLA screen this is the checkbox on **Add Target**; for an existing target use `PATCH /v1/sla/targets/:id`.

### API

Calendars are managed through the API; the SLA screen only selects among them. Any signed-in user of the tenant can read calendars and SLA policies. Creating, changing or deleting a calendar, holiday, SLA policy or target needs the `settings:update` permission, which only the `admin` role has by default; other users get `403`.

A time zone is `UTC` or an IANA `Area/Location` name such as `America/New_York`. Abbreviations such as `PST` or `BST` and fixed offsets such as `+05:00` are refused.

| Method and path (under `/v1/sla`) | Purpose |
| --- | --- |
| `GET /calendars`, `GET /calendars/:id` | Calendars with their holidays |
| `POST /calendars`, `PATCH /calendars/:id`, `DELETE /calendars/:id` | Manage calendars. A calendar a policy uses cannot be deleted |
| `GET`, `POST /calendars/:id/holidays` | List and add holidays |
| `PATCH`, `DELETE /calendars/:id/holidays/:holidayId` | Change and remove holidays |

```json
{
  "name": "New York office",
  "timezone": "America/New_York",
  "workingWindows": [
    { "day": 1, "start": "09:00", "end": "12:00" },
    { "day": 1, "start": "13:00", "end": "17:00" }
  ],
  "isDefault": true
}
```

`day` is 0 (Sunday) to 6 (Saturday). Windows on one day must not overlap, `end` must be after `start`, and `24:00` means the end of the day. `timezone` must be an IANA name. A holiday is `{ "date": "2026-12-25", "name": "Christmas" }`. The default calendar is the one preselected for a new policy in the SLA screen; the API does not apply it by itself.

## Pause statuses

A policy lists the issue statuses that stop the clock (`pauseStatuses`: any of `new`, `assigned`, `in_progress`, `pending`; empty by default). Waiting on the requester is `pending`.

- Entering a listed status records `sla_paused_at`. No breach or warning is raised while paused.
- Leaving it, including by resolving or closing, moves both due dates out by the working time spent paused (all of the time, for a target that runs 24x7) and adds the working time to `sla_paused_minutes`. A response made while paused moves its due date only by the time paused before it.
- The issue screen shows a **Paused** badge.

## Warnings

A policy's `warningPercentages` (default `[75, 90]`, values 1 to 99, empty to disable) set when warnings go out, as a share of the working time of each target. Each is sent once per issue for the response target and once for the resolution target, in app and by email, to the assignee and the assigned group's manager. If neither exists, tenant admins and managers get it.

The per-target `warningThresholdPercent` does not send anything; use the policy's `warningPercentages`.

## Changes and open issues

The calendar, holidays, targets, pause statuses and warning percentages in force are copied onto each issue when it is raised. Editing a policy or calendar affects only issues raised afterwards.

Issues raised before this feature keep their due dates, run 24x7, never pause, and are warned at 75% and 90%.

## Monitor

A BullMQ repeatable job (queue `sla-monitor`, every minute) runs the sweep: it is scheduled in Redis, so one backend replica runs each one. It flags issues past a due date (`sla_breached`, `response_met`, `resolution_met`), notifies, and sends warnings. An issue already marked `sla_breached` is not flagged again.

## Upgrading

Run `npm run migrate` in `backend` (migration `041_sla_business_hours`) before starting the new version.

Changing SLA policies and targets used to need only a sign-in. It now needs `settings:update`. Give whoever else manages SLAs the `admin` role, or a custom role that has that permission (it also covers tenant settings); the built-in roles other than `admin` cannot be edited.
