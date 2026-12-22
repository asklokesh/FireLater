"""Verify that ambiguous API outcomes during a recovery drill never replay a write."""

import unittest
from types import SimpleNamespace
from unittest.mock import Mock

from resilience import HttpFailure, Lab


def unavailable(**headers):
    response = SimpleNamespace(status=503, getheader=headers.get)
    return HttpFailure("POST", "/v1/issues", response, b'{"code":"DATABASE_ERROR"}', 201)


class WriteProbeTests(unittest.TestCase):
    def exercise(self, posts, rows, *, read_failures=0, expect_error=False):
        lab = Lab()
        post = Mock(side_effect=posts)

        def request(method, path, *args, **kwargs):
            nonlocal read_failures
            if method == "POST":
                return post()
            if path == "/ready":
                return {"status": "ok"}, "api-b"
            self.assertEqual(path, "/v1/issues/fixture")
            if read_failures:
                read_failures -= 1
                raise RuntimeError("Read temporarily unavailable")
            return {"issue": {"title": "probe"}}, "api-b"

        def poll(name, callback, **kwargs):
            for _ in range(3):
                try:
                    result = callback()
                    if result:
                        return result
                except RuntimeError:
                    pass
            raise RuntimeError("Probe did not converge: " + name)

        lab.wait = poll
        lab.http = request
        query_results = iter(rows)
        lab.sql = lambda *_: next(query_results, "")
        if expect_error:
            with self.assertRaises(HttpFailure):
                lab.smoke_write("stage", "probe", "tenant_fixture", "standby")
        else:
            self.assertEqual(lab.smoke_write("stage", "probe", "tenant_fixture", "standby"), "fixture")
        self.assertEqual(post.call_count, len(posts))

    def test_retries_only_when_the_router_rejected_before_forwarding(self):
        self.exercise(
            [unavailable(**{"X-Lab-Admission": "no-replica"}), ({"id": "fixture"}, "api-b")],
            ["fixture"],
        )

    def test_reconciles_an_upstream_503_or_disconnect_with_the_committed_row(self):
        for error in (unavailable(**{"X-Lab-Replica": "api-b"}), RuntimeError("disconnected")):
            with self.subTest(error=str(error)):
                self.exercise([error], ["", "fixture", "fixture"])

    def test_unknown_or_upstream_503_without_a_committed_row_fails(self):
        for headers in ({}, {"X-Lab-Replica": "api-b"}):
            with self.subTest(headers=headers):
                self.exercise([unavailable(**headers)], [], expect_error=True)

    def test_read_after_write_retries_the_read_only(self):
        self.exercise([({"issue": {"id": "fixture"}}, "api-b")], ["fixture"], read_failures=1)


if __name__ == "__main__":
    unittest.main()
