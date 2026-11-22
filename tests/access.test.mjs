import assert from "node:assert/strict";
import test from "node:test";
import { accessStatus, staffHome } from "../src/lib/auth/access.ts";

const active = role => ({ role, is_active: true });

test("staff endpoints distinguish unauthenticated and unauthorized callers", () => {
  for (const role of ["admin", "driver"]) {
    assert.equal(accessStatus(null, null, role), 401);
    assert.equal(accessStatus("user", null, role), 403);
    assert.equal(accessStatus("user", active("customer"), role), 403);
    assert.equal(accessStatus("user", { role, is_active: false }, role), 403);
  }
});

test("staff roles cannot cross into the other role's workspace", () => {
  assert.equal(accessStatus("driver", active("driver"), "admin"), 403);
  assert.equal(accessStatus("admin", active("admin"), "driver"), 403);
  assert.equal(accessStatus("driver", active("driver"), "driver"), 200);
  assert.equal(accessStatus("admin", active("admin"), "admin"), 200);
  assert.equal(staffHome("driver"), "/driver");
  assert.equal(staffHome("admin"), "/admin");
});
