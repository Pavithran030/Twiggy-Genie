import process from "node:process";
import { URL } from "node:url";
import { randomBytes, randomUUID } from "node:crypto";
import dotenv from "dotenv";

dotenv.config({ quiet: true });
const origin = new URL(process.argv[2] || process.env.PUBLIC_BASE_URL || "http://localhost:3001");
if (
  origin.protocol !== "https:" &&
  !["localhost", "127.0.0.1", "[::1]"].includes(origin.hostname)
) {
  throw new Error("Use an HTTPS origin for a hosted reviewer account.");
}
const email = `reviewer-${randomUUID()}@example.test`;
const password = randomBytes(18).toString("base64url");
async function post(path, body) {
  const response = await globalThis.fetch(new URL(path, origin), {
    method: "POST",
    redirect: "error",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body)
  });
  if (!response.ok) throw new Error(`${path} returned HTTP ${response.status}`);
  if (!response.headers.has("set-cookie")) throw new Error("Expected a session cookie");
}
await post("/api/auth/signup", {
  email,
  password,
  diet: "veg",
  city: "Bengaluru",
  allergens: ["peanut"],
  budget: 500
});
await post("/api/auth/login", { email, password });
process.stdout.write(`Sign in at ${origin.origin}\nEmail: ${email}\nPassword: ${password}\n`);
