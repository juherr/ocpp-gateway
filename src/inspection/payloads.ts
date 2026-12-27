import type { Issue } from "./inspection";

type PayloadIssue = Pick<Issue, "reason" | "path" | "keyword" | "missing">;

/** The versions the gateway negotiates whose schemas are bundled. */
export type InspectedVersion = "1.6" | "2.0.1";

/** Checks payloads against the OCPP schemas. */
export interface PayloadChecker {
  request(
    version: InspectedVersion,
    action: string,
    sender: "station" | "csms",
    payload: unknown,
  ): PayloadIssue | undefined;
  response(version: InspectedVersion, action: string, payload: unknown): PayloadIssue | undefined;
}

/** Loaded on demand: the schemas weigh more than the rest of the gateway. */
export async function loadPayloadChecker(): Promise<PayloadChecker> {
  const [{ authorizeAction, createValidator }, v16, v201] = await Promise.all([
    import("@open-ocpp-stack/ocpp-ts/validation"),
    import("@open-ocpp-stack/ocpp-ts/validation/v16"),
    import("@open-ocpp-stack/ocpp-ts/validation/v201"),
  ]);
  // Only the first issue of a payload is logged.
  const limits = { maxIssues: 1 };
  const validators = {
    "1.6": createValidator({ version: "1.6", schemas: v16.schemas, limits }),
    "2.0.1": createValidator({ version: "2.0.1", schemas: v201.schemas, limits }),
  };

  const validate = (
    version: InspectedVersion,
    action: string,
    kind: "request" | "response",
    payload: unknown,
  ): PayloadIssue | undefined => {
    // OCPP-J allows `null` for an empty payload; the schemas only know `{}`.
    const result = validators[version].validate(action, kind, payload ?? {});
    if (result.ok) return undefined;
    const [first] = result.error.diagnostics;
    return {
      reason: first.category,
      path: first.instancePath,
      keyword: first.keyword,
      missing: first.missingProperty,
    };
  };

  return {
    request(version, action, sender, payload) {
      const receiver = sender === "station" ? "csms" : "station";
      const allowed = authorizeAction({ version, action, frame: "call", sender, receiver });
      if (!allowed.ok) return { reason: allowed.error.reason };
      return validate(version, action, "request", payload);
    },
    response(version, action, payload) {
      return validate(version, action, "response", payload);
    },
  };
}
