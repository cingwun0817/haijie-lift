import { describe, expect, it } from "vitest";
import { POST } from "./route";

const post = (query: string) => POST(new Request(`http://localhost/api/remember-site${query}`, { method: "POST" }));

describe("記住上次選的廠區", () => {
  it("由伺服器寫入保留一年的 cookie", async () => {
    const response = await post("?site=12");

    expect(response.status).toBe(204);
    expect(response.headers.get("Set-Cookie")).toMatch(/^haijie_site=12; Path=\/; Max-Age=31536000; HttpOnly; SameSite=Lax/);
  });

  it("廠區不是正整數時不寫入", async () => {
    for (const query of ["", "?site=", "?site=0", "?site=1.5", "?site=1;Domain=x"]) {
      const response = await post(query);
      expect([response.status, response.headers.get("Set-Cookie")]).toEqual([400, null]);
    }
  });
});
