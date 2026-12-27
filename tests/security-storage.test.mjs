import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { checkRateLimit } from "../lib/rate-limit.ts";
import { scopedKey } from "../lib/storage.ts";

describe("checkRateLimit", () => {
  it("allows requests within limit and blocks once exceeded", () => {
    const opts = { namespace: "test-rl", limit: 2, windowMs: 10_000 };
    const t0 = 1_000_000;

    const r1 = checkRateLimit("ip-1", opts, t0);
    assert.equal(r1.allowed, true);
    assert.equal(r1.remaining, 1);

    const r2 = checkRateLimit("ip-1", opts, t0 + 100);
    assert.equal(r2.allowed, true);
    assert.equal(r2.remaining, 0);

    const r3 = checkRateLimit("ip-1", opts, t0 + 200);
    assert.equal(r3.allowed, false);
    assert.equal(r3.remaining, 0);
    assert.ok(r3.retryAfterSeconds >= 1);
  });

  it("resets counter after window expires", () => {
    const opts = { namespace: "test-rl-reset", limit: 1, windowMs: 5_000 };
    const t0 = 2_000_000;

    assert.equal(checkRateLimit("ip-2", opts, t0).allowed, true);
    assert.equal(checkRateLimit("ip-2", opts, t0 + 100).allowed, false);
    assert.equal(checkRateLimit("ip-2", opts, t0 + 5_001).allowed, true);
  });
});

describe("scopedKey", () => {
  it("keeps guest keys un-namespaced", () => {
    assert.equal(scopedKey("atlaslearn_income", null), "atlaslearn_income");
    assert.equal(scopedKey("atlaslearn_income", undefined), "atlaslearn_income");
  });

  it("namespaces keys per Firebase userId", () => {
    assert.equal(
      scopedKey("atlaslearn_income", "uid_alice"),
      "atlaslearn_income__u_uid_alice"
    );
    assert.notEqual(
      scopedKey("atlaslearn_income", "uid_alice"),
      scopedKey("atlaslearn_income", "uid_bob")
    );
  });
});
