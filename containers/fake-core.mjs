/**
 * Atrapa Core dla próby kontenera (smoke.mjs). Działa w obrazie `tools` produktu, bo tam jest `@monorise-team/testing`
 * w wersji używanej przez produkt. Zakłada firmę Acme z Ownerem i wypisuje token do API produktu.
 */
import { createFakeCore } from "@monorise-team/testing";

const { url, product, clientId, clientSecret, audience } = JSON.parse(process.env.SMOKE_CORE);
const scopes = [
  "permissions.register",
  "permissions.read",
  "directory.read",
  "events.read",
  "events.publish",
  "audit.write",
  "notifications.send",
  "employees.sync",
  "resource_roles.write",
  "usage.report",
  "data_requests.write",
].map((name) => `core:${name}`);

const core = await createFakeCore({
  issuer: url,
  coreApiUrl: url,
  products: [{ key: product, clientId, clientSecret, scopes }],
});
const company = core.organization({ name: "Acme" });
const { accountId } = company.addEmployee({ firstName: "Anna", lastName: "Kowalska", email: "anna@acme.test" });
company.setOwner(accountId);
company.grantEntitlement(product);
company.grantAppAccess(accountId, product);
await core.listen({ host: "0.0.0.0", port: Number(new URL(url).port) });
const token = await company.signUserToken(accountId, { audience, expiresIn: 900 });
console.log(JSON.stringify({ token }));
