# Local recovery rehearsal

With Docker available and a current `firelater-api:local` image, run:

```sh
python3 scripts/lab/resilience.py
```

The rehearsal creates a randomly named Compose project, ephemeral credentials and an API endpoint bound to a random loopback port. It verifies each component before injecting a failure. It removes the project's containers, networks and volumes at the end. A timed JSON result is written under `.firelater/resilience-*.json`. Failures also produce a redacted diagnostic log. `LAB_API_IMAGE` selects an alternative locally built API image for testing a pending fix.

The rehearsal pins the local API image ID across replica recreation. Each recovery write must create exactly one row on the current database primary and read back the same record through the API. The JSON includes the image ID, write attempts and observed temporary rejections. Run `python3 scripts/lab/test_resilience.py` to exercise replay behavior for refused, disconnected and completed requests.

The sequence checks two API replicas, fences the database primary before explicitly promoting a caught-up streaming standby, and allows three Redis Sentinels to elect the surviving cache replica. It backs up an attachment outside both S3 services, stops the original service, restores bytes into the independent store and downloads through the application. It then recreates the surviving API with replacement signing and encryption keys, demonstrates that the old session and encrypted connector credential are unusable, restores the offline keys and verifies the original session, decrypted credential, attachment and fresh API writes.

The result measures a deliberately isolated single-host rehearsal. Full-site recovery, actual cross-zone network conditions, production retention policies and an independently operated secret backup require deployment-specific exercises.
