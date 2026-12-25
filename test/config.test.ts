import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { version as packageVersion } from "../package.json";
import { loadConfig } from "../src/config";

describe("loadConfig", () => {
  const environmentVariables = [
    "ROUTES_FILE",
    "LOG_LEVEL",
    "LOG_DEBUG_MESSAGE_MAX_LENGTH",
    "PORT",
    "LISTEN_HOST",
    "TENANT_BASE_DOMAIN",
    "TENANT_HOST_HEADER",
    "MAX_MESSAGE_BYTES",
    "MAX_BUFFERED_BYTES",
    "MAX_SESSIONS",
    "MAX_PENDING_SESSIONS",
    "MAX_SESSIONS_PER_SOURCE",
    "CLIENT_IP_HEADER",
    "CHARGER_PING_INTERVAL",
    "PROTOCOL_INSPECTION",
    "TRACE_ENABLED",
    "TRACE_MONGODB_URI",
    "TRACE_MONGODB_DATABASE",
    "TRACE_RETENTION_DAYS",
    "TRACE_QUEUE_MAX",
    "SENTRY_DSN",
    "SENTRY_ENVIRONMENT",
    "SENTRY_RELEASE",
    "VIEWER_ENABLED",
    "VIEWER_USERNAME",
    "VIEWER_PASSWORD",
    "VIEWER_HOST",
    "VIEWER_PORT",
    "VIEWER_MAX_BUFFERED_MESSAGES",
    "VIEWER_MAX_CLIENTS",
    "VIEWER_CLIENT_IP_HEADER",
  ] as const;

  beforeEach(() => {
    for (const envName of environmentVariables) {
      vi.stubEnv(envName, undefined);
    }
  });

  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it("applies defaults", () => {
    const config = loadConfig();

    expect(config.port).toBe(9000);
    expect(config.listenHost).toBeUndefined();
    expect(config.routesFile).toBe("./routes.json");
    expect(config.loggerConfig.logLevel).toBe("info");
    expect(config.loggerConfig.debugMessageMaxLength).toBe(120);
    expect(config.tenantBaseDomain).toBeUndefined();
    expect(config.tenantHostHeader).toBeUndefined();
    expect(config.maxMessageBytes).toBe(1024 * 1024);
    expect(config.maxSessions).toBeUndefined();
    expect(config.maxPendingSessions).toBeUndefined();
    expect(config.maxSessionsPerSource).toBeUndefined();
    expect(config.clientIpHeader).toBeUndefined();
    expect(config.chargerPingIntervalMs).toBe(0);
    expect(config.inspection).toBeUndefined();
    expect(config.trace).toBeUndefined();
    expect(config.sentry).toBeUndefined();
    expect(config.viewer).toBeUndefined();
  });

  it("reads the session limits", () => {
    vi.stubEnv("MAX_SESSIONS", "500");
    vi.stubEnv("MAX_PENDING_SESSIONS", " 50 ");
    vi.stubEnv("MAX_SESSIONS_PER_SOURCE", "1");

    const config = loadConfig();
    expect(config.maxSessions).toBe(500);
    expect(config.maxPendingSessions).toBe(50);
    expect(config.maxSessionsPerSource).toBe(1);
  });

  it.each(["MAX_SESSIONS", "MAX_PENDING_SESSIONS", "MAX_SESSIONS_PER_SOURCE"])(
    "treats an empty %s as unlimited",
    (name) => {
      vi.stubEnv(name, "  ");

      const config = loadConfig();
      expect(config.maxSessions).toBeUndefined();
      expect(config.maxPendingSessions).toBeUndefined();
      expect(config.maxSessionsPerSource).toBeUndefined();
    },
  );

  it("normalises CLIENT_IP_HEADER to lowercase, empty meaning unset", () => {
    vi.stubEnv("CLIENT_IP_HEADER", "CF-Connecting-IP");
    expect(loadConfig().clientIpHeader).toBe("cf-connecting-ip");

    vi.stubEnv("CLIENT_IP_HEADER", " ");
    expect(loadConfig().clientIpHeader).toBeUndefined();
  });

  it("reads MAX_MESSAGE_BYTES", () => {
    vi.stubEnv("MAX_MESSAGE_BYTES", "2048");

    expect(loadConfig().maxMessageBytes).toBe(2048);
  });

  it("accepts the largest MAX_MESSAGE_BYTES ws can enforce", () => {
    vi.stubEnv("MAX_MESSAGE_BYTES", "2147483647");

    expect(loadConfig().maxMessageBytes).toBe(2147483647);
  });

  it("treats an empty MAX_MESSAGE_BYTES as the default", () => {
    vi.stubEnv("MAX_MESSAGE_BYTES", "  ");

    expect(loadConfig().maxMessageBytes).toBe(1024 * 1024);
  });

  it.each([
    { maxMessageBytes: undefined, expected: 1024 * 1024 },
    { maxMessageBytes: "2048", expected: 1024 * 1024 },
    { maxMessageBytes: String(4 * 1024 * 1024), expected: 4 * 1024 * 1024 },
  ])(
    "defaults MAX_BUFFERED_BYTES to $expected with MAX_MESSAGE_BYTES $maxMessageBytes",
    ({ maxMessageBytes, expected }) => {
      vi.stubEnv("MAX_MESSAGE_BYTES", maxMessageBytes);
      vi.stubEnv("MAX_BUFFERED_BYTES", " ");

      expect(loadConfig().maxBufferedBytes).toBe(expected);
    },
  );

  it("reads MAX_BUFFERED_BYTES", () => {
    vi.stubEnv("MAX_BUFFERED_BYTES", String(8 * 1024 * 1024));

    expect(loadConfig().maxBufferedBytes).toBe(8 * 1024 * 1024);
  });

  it("refuses MAX_BUFFERED_BYTES below MAX_MESSAGE_BYTES", () => {
    vi.stubEnv("MAX_MESSAGE_BYTES", String(4 * 1024 * 1024));
    vi.stubEnv("MAX_BUFFERED_BYTES", String(2 * 1024 * 1024));

    expect(() => loadConfig()).toThrow("Invalid value for environment variable MAX_BUFFERED_BYTES");
  });

  it.each([
    ["off", undefined],
    ["envelope", "envelope"],
    ["PAYLOAD", "payload"],
  ])("reads PROTOCOL_INSPECTION '%s' as %s", (value, expected) => {
    vi.stubEnv("PROTOCOL_INSPECTION", value);

    expect(loadConfig().inspection).toBe(expected);
  });

  it("rejects an unknown PROTOCOL_INSPECTION", () => {
    vi.stubEnv("PROTOCOL_INSPECTION", "strict");

    expect(() => loadConfig()).toThrow("PROTOCOL_INSPECTION");
  });

  it.each([
    { value: "60", expected: 60_000 },
    { value: " 1 ", expected: 1000 },
    { value: "3600", expected: 3_600_000 },
    { value: "0", expected: 0 },
    { value: "  ", expected: 0 },
  ])("reads CHARGER_PING_INTERVAL '$value' as $expected ms", ({ value, expected }) => {
    vi.stubEnv("CHARGER_PING_INTERVAL", value);

    expect(loadConfig().chargerPingIntervalMs).toBe(expected);
  });

  it.each(["127.0.0.1", "::1", "localhost", "0.0.0.0"])("reads LISTEN_HOST %s", (value) => {
    vi.stubEnv("LISTEN_HOST", ` ${value} `);

    expect(loadConfig().listenHost).toBe(value);
  });

  it("treats an empty LISTEN_HOST as unset", () => {
    vi.stubEnv("LISTEN_HOST", "  ");

    expect(loadConfig().listenHost).toBeUndefined();
  });

  it("normalises TENANT_BASE_DOMAIN", () => {
    vi.stubEnv("TENANT_BASE_DOMAIN", "OCPP.Example.com.");

    expect(loadConfig().tenantBaseDomain).toBe("ocpp.example.com");
  });

  it("normalises TENANT_HOST_HEADER to lowercase", () => {
    vi.stubEnv("TENANT_HOST_HEADER", "X-Forwarded-Host");

    expect(loadConfig().tenantHostHeader).toBe("x-forwarded-host");
  });

  it.each(["TENANT_BASE_DOMAIN", "TENANT_HOST_HEADER"])("treats an empty %s as unset", (name) => {
    vi.stubEnv(name, "  ");

    const config = loadConfig();
    expect(config.tenantBaseDomain).toBeUndefined();
    expect(config.tenantHostHeader).toBeUndefined();
  });

  it("reads ROUTES_FILE", () => {
    vi.stubEnv("ROUTES_FILE", "/etc/ocpp-gateway/routes.json");

    expect(loadConfig().routesFile).toBe("/etc/ocpp-gateway/routes.json");
  });

  it.each([
    { description: "empty", value: "" },
    { description: "whitespace", value: "   " },
  ])("disables debug message truncation when env var is $description", ({ value }) => {
    vi.stubEnv("LOG_DEBUG_MESSAGE_MAX_LENGTH", value);

    expect(loadConfig().loggerConfig.debugMessageMaxLength).toBeUndefined();
  });

  it.each([
    { value: "1", expected: 1 },
    { value: "65535", expected: 65535 },
  ])("accepts port boundary $value", ({ value, expected }) => {
    vi.stubEnv("PORT", value);

    expect(loadConfig().port).toBe(expected);
  });

  it.each([
    {
      envName: "PORT",
      value: "70000",
      expectedCause: 'Value must be an integer between 1 and 65535: "70000"',
    },
    {
      envName: "PORT",
      value: "9000junk",
      expectedCause: 'Invalid integer: "9000junk"',
    },
    {
      envName: "PORT",
      value: "3.14",
      expectedCause: 'Invalid integer: "3.14"',
    },
    {
      envName: "LOG_DEBUG_MESSAGE_MAX_LENGTH",
      value: "0",
      expectedCause: 'Value must be a positive integer: "0"',
    },
    {
      envName: "LOG_DEBUG_MESSAGE_MAX_LENGTH",
      value: "abc",
      expectedCause: 'Invalid integer: "abc"',
    },
    {
      envName: "LISTEN_HOST",
      value: "127.0.0.1:9000",
      expectedCause: 'Invalid listen host: "127.0.0.1:9000"',
    },
    {
      envName: "TENANT_BASE_DOMAIN",
      value: "ocpp.example.com:443",
      expectedCause: 'Invalid hostname: "ocpp.example.com:443"',
    },
    {
      envName: "TENANT_BASE_DOMAIN",
      value: "*.ocpp.example.com",
      expectedCause: 'Invalid hostname: "*.ocpp.example.com"',
    },
    {
      envName: "TENANT_HOST_HEADER",
      value: "X Forwarded Host",
      expectedCause: 'Invalid HTTP header name: "X Forwarded Host"',
    },
    {
      envName: "MAX_MESSAGE_BYTES",
      value: "1MiB",
      expectedCause: 'Invalid integer: "1MiB"',
    },
    {
      envName: "MAX_MESSAGE_BYTES",
      value: "0",
      expectedCause: 'Value must be an integer between 1 and 2147483647: "0"',
    },
    {
      envName: "MAX_MESSAGE_BYTES",
      value: "-1",
      expectedCause: 'Value must be an integer between 1 and 2147483647: "-1"',
    },
    {
      // ws truncates maxPayload to a signed 32-bit integer: this would wrap to
      // a negative value and disable the limit.
      envName: "MAX_MESSAGE_BYTES",
      value: "2147483648",
      expectedCause: 'Value must be an integer between 1 and 2147483647: "2147483648"',
    },
    {
      envName: "MAX_BUFFERED_BYTES",
      value: "1048575",
      expectedCause: 'Value must be an integer between 1048576 and 9007199254740991: "1048575"',
    },
    {
      envName: "MAX_BUFFERED_BYTES",
      value: "4MiB",
      expectedCause: 'Invalid integer: "4MiB"',
    },
    {
      envName: "CHARGER_PING_INTERVAL",
      value: "-1",
      expectedCause: 'Value must be an integer between 0 and 3600: "-1"',
    },
    {
      envName: "CHARGER_PING_INTERVAL",
      value: "3601",
      expectedCause: 'Value must be an integer between 0 and 3600: "3601"',
    },
    {
      envName: "CHARGER_PING_INTERVAL",
      value: "1.5",
      expectedCause: 'Invalid integer: "1.5"',
    },
    {
      envName: "MAX_SESSIONS",
      value: "0",
      expectedCause: 'Value must be a positive integer: "0"',
    },
    {
      envName: "MAX_SESSIONS",
      value: "-1",
      expectedCause: 'Value must be a positive integer: "-1"',
    },
    {
      envName: "MAX_SESSIONS",
      value: "abc",
      expectedCause: 'Invalid integer: "abc"',
    },
    {
      envName: "MAX_PENDING_SESSIONS",
      value: "0",
      expectedCause: 'Value must be a positive integer: "0"',
    },
    {
      envName: "MAX_PENDING_SESSIONS",
      value: "-1",
      expectedCause: 'Value must be a positive integer: "-1"',
    },
    {
      envName: "MAX_PENDING_SESSIONS",
      value: "abc",
      expectedCause: 'Invalid integer: "abc"',
    },
    {
      envName: "MAX_SESSIONS_PER_SOURCE",
      value: "0",
      expectedCause: 'Value must be a positive integer: "0"',
    },
    {
      envName: "MAX_SESSIONS_PER_SOURCE",
      value: "-1",
      expectedCause: 'Value must be a positive integer: "-1"',
    },
    {
      envName: "MAX_SESSIONS_PER_SOURCE",
      value: "abc",
      expectedCause: 'Invalid integer: "abc"',
    },
    {
      envName: "CLIENT_IP_HEADER",
      value: "X Real IP",
      expectedCause: 'Invalid HTTP header name: "X Real IP"',
    },
    {
      envName: "LOG_LEVEL",
      value: "verbose",
      expectedCause: 'Invalid value: "verbose". Expected one of: debug, info, warn, error.',
    },
  ])("rejects invalid $envName value $value", ({ envName, value, expectedCause }) => {
    vi.stubEnv(envName, value);

    expect(() => loadConfig()).toThrow(
      `Invalid value for environment variable ${envName}: ${expectedCause}`,
    );
  });

  it("parses custom log settings", () => {
    vi.stubEnv("LOG_LEVEL", "warn");
    vi.stubEnv("LOG_DEBUG_MESSAGE_MAX_LENGTH", "77");
    vi.stubEnv("PORT", "9001");

    const config = loadConfig();

    expect(config.loggerConfig.logLevel).toBe("warn");
    expect(config.loggerConfig.debugMessageMaxLength).toBe(77);
    expect(config.port).toBe(9001);
  });

  describe("trace archiving", () => {
    const enable = () => {
      vi.stubEnv("TRACE_ENABLED", "true");
      vi.stubEnv("TRACE_MONGODB_URI", "mongodb://user:s3cret@mongo.example.com:27017/?tls=true");
    };

    it("is disabled by default, whatever the other TRACE_ settings", () => {
      vi.stubEnv("TRACE_MONGODB_URI", "not a uri");
      vi.stubEnv("TRACE_RETENTION_DAYS", "-1");

      expect(loadConfig().trace).toBeUndefined();
    });

    it("applies defaults once enabled", () => {
      enable();

      expect(loadConfig().trace).toEqual({
        mongodbUri: "mongodb://user:s3cret@mongo.example.com:27017/?tls=true",
        database: "ocpp_gateway",
        retentionDays: 30,
        queueMax: 10_000,
        requireCapped: false,
      });
    });

    it("reads every setting", () => {
      enable();
      vi.stubEnv("TRACE_MONGODB_URI", " mongodb+srv://cluster.example.com ");
      vi.stubEnv("TRACE_MONGODB_DATABASE", "traces");
      vi.stubEnv("TRACE_RETENTION_DAYS", "7");
      vi.stubEnv("TRACE_QUEUE_MAX", "500");
      vi.stubEnv("TRACE_REQUIRE_CAPPED", "true");

      expect(loadConfig().trace).toEqual({
        mongodbUri: "mongodb+srv://cluster.example.com",
        database: "traces",
        retentionDays: 7,
        queueMax: 500,
        requireCapped: true,
      });
    });

    it("requires TRACE_MONGODB_URI", () => {
      vi.stubEnv("TRACE_ENABLED", "true");

      expect(() => loadConfig()).toThrow(
        "Invalid value for environment variable TRACE_MONGODB_URI: required when TRACE_ENABLED is true",
      );
    });

    it("rejects a non-MongoDB URI without echoing it", () => {
      enable();
      vi.stubEnv("TRACE_MONGODB_URI", "https://user:s3cret@mongo.example.com");

      expect(() => loadConfig()).toThrow(
        "Invalid value for environment variable TRACE_MONGODB_URI: must start with mongodb:// or mongodb+srv://",
      );
      expect(() => loadConfig()).not.toThrow(/s3cret/);
    });

    it.each([
      { envName: "TRACE_ENABLED", value: "yes", expectedCause: /Invalid boolean value/ },
      { envName: "TRACE_REQUIRE_CAPPED", value: "yes", expectedCause: /Invalid boolean value/ },
      { envName: "TRACE_MONGODB_DATABASE", value: "a/b", expectedCause: /Invalid database name/ },
      { envName: "TRACE_MONGODB_DATABASE", value: "a.b", expectedCause: /Invalid database name/ },
      {
        envName: "TRACE_MONGODB_DATABASE",
        value: "x".repeat(64),
        expectedCause: /Invalid database name/,
      },
      { envName: "TRACE_RETENTION_DAYS", value: "0", expectedCause: /between 1 and 36500/ },
      { envName: "TRACE_RETENTION_DAYS", value: "1.5", expectedCause: /Invalid integer/ },
      { envName: "TRACE_QUEUE_MAX", value: "0", expectedCause: /between 1 and 1000000/ },
    ])("rejects invalid $envName value $value", ({ envName, value, expectedCause }) => {
      enable();
      vi.stubEnv(envName, value);

      expect(() => loadConfig()).toThrow(`Invalid value for environment variable ${envName}`);
      expect(() => loadConfig()).toThrow(expectedCause);
    });

    it("refuses MAX_MESSAGE_BYTES above what a MongoDB document can hold", () => {
      enable();
      vi.stubEnv("MAX_MESSAGE_BYTES", String(15 * 1024 * 1024 + 1));

      expect(() => loadConfig()).toThrow(
        "Invalid value for environment variable MAX_MESSAGE_BYTES: must not exceed 15728640 when TRACE_ENABLED is true",
      );
    });
  });

  describe("error reporting", () => {
    const dsn = "https://publickey@o1.ingest.sentry.example.com/42";

    it.each(["", "  "])("is disabled by an empty SENTRY_DSN (%j)", (value) => {
      vi.stubEnv("SENTRY_DSN", value);
      vi.stubEnv("SENTRY_ENVIRONMENT", "production");

      expect(loadConfig().sentry).toBeUndefined();
    });

    it("defaults the release to the package version", () => {
      vi.stubEnv("SENTRY_DSN", ` ${dsn} `);

      expect(loadConfig().sentry).toEqual({
        dsn,
        environment: undefined,
        release: `ocpp-gateway@${packageVersion}`,
      });
    });

    it.each([
      "http://publickey:secretkey@sentry.example.com:9000/prefix/42",
      "https://public_key_1@[::1]/7",
    ])("accepts the DSN %j", (value) => {
      vi.stubEnv("SENTRY_DSN", value);

      expect(loadConfig().sentry?.dsn).toBe(value);
    });

    it("reads every setting", () => {
      vi.stubEnv("SENTRY_DSN", dsn);
      vi.stubEnv("SENTRY_ENVIRONMENT", " staging ");
      vi.stubEnv("SENTRY_RELEASE", " ocpp-gateway@1.2.3-rc.1 ");

      expect(loadConfig().sentry).toEqual({
        dsn,
        environment: "staging",
        release: "ocpp-gateway@1.2.3-rc.1",
      });
    });

    it.each([
      "not a url",
      "ftp://publickey@sentry.example.com/42",
      "https://sentry.example.com/42",
      "https://publickey@sentry.example.com/",
      "https://publickey@sentry.example.com/my-project",
      "https://publickey@sentry.example.com/42/extra",
      "https://publickey@sentry.example.com/42/",
      "https://public-key@sentry.example.com/42",
    ])("rejects the invalid DSN %j without echoing it", (value) => {
      vi.stubEnv("SENTRY_DSN", value);

      expect(() => loadConfig()).toThrow(
        "Invalid value for environment variable SENTRY_DSN: must be http(s)://<key>@<host>/<numeric projectId>",
      );
      expect(() => loadConfig()).not.toThrow(/publickey/);
    });
  });
  describe("live trace viewer", () => {
    // Distinctive values, so a test can tell they never leak into an error.
    const USERNAME = "viewer-user-7f3a9c";
    const PASSWORD = "s3cr3t-viewer-pw-91d2e8";

    const enable = () => {
      vi.stubEnv("VIEWER_ENABLED", "true");
      vi.stubEnv("VIEWER_USERNAME", USERNAME);
      vi.stubEnv("VIEWER_PASSWORD", PASSWORD);
    };

    /** The thrown error's message and its causes', where a secret could hide. */
    const thrownMessages = (): string => {
      try {
        loadConfig();
      } catch (error) {
        const messages: string[] = [];
        for (let e: unknown = error; e instanceof Error; e = e.cause) messages.push(e.message);
        return messages.join("\n");
      }
      throw new Error("loadConfig() did not throw");
    };

    it("is disabled by default, ignoring the other viewer variables", () => {
      vi.stubEnv("VIEWER_USERNAME", USERNAME);
      vi.stubEnv("VIEWER_PORT", "not a port");
      vi.stubEnv("VIEWER_MAX_CLIENTS", "0");

      expect(loadConfig().viewer).toBeUndefined();
      vi.stubEnv("VIEWER_ENABLED", "false");
      expect(loadConfig().viewer).toBeUndefined();
    });

    it("applies defaults", () => {
      enable();

      expect(loadConfig().viewer).toEqual({
        username: USERNAME,
        password: PASSWORD,
        host: "127.0.0.1",
        port: 9001,
        maxBufferedMessages: 1000,
        maxClients: 5,
        clientIpHeader: undefined,
      });
    });

    it("does not enable trace archiving nor lift its message size cap", () => {
      enable();
      vi.stubEnv("MAX_MESSAGE_BYTES", String(64 * 1024 * 1024));

      const config = loadConfig();
      expect(config.trace).toBeUndefined();
      expect(config.maxMessageBytes).toBe(64 * 1024 * 1024);
    });

    it("reads custom values", () => {
      enable();
      vi.stubEnv("VIEWER_HOST", " 0.0.0.0 ");
      vi.stubEnv("VIEWER_PORT", "9100");
      vi.stubEnv("VIEWER_MAX_BUFFERED_MESSAGES", "5000");
      vi.stubEnv("VIEWER_MAX_CLIENTS", "2");
      vi.stubEnv("VIEWER_CLIENT_IP_HEADER", "X-Real-IP");

      expect(loadConfig().viewer).toMatchObject({
        host: "0.0.0.0",
        port: 9100,
        maxBufferedMessages: 5000,
        maxClients: 2,
        clientIpHeader: "x-real-ip",
      });
    });

    it("accepts an IPv6 address or a hostname as VIEWER_HOST", () => {
      enable();
      vi.stubEnv("VIEWER_HOST", "::1");
      expect(loadConfig().viewer?.host).toBe("::1");
      vi.stubEnv("VIEWER_HOST", "localhost");
      expect(loadConfig().viewer?.host).toBe("localhost");
    });

    it("keeps the password verbatim, surrounding spaces included", () => {
      enable();
      vi.stubEnv("VIEWER_PASSWORD", `  ${PASSWORD} `);

      expect(loadConfig().viewer?.password).toBe(`  ${PASSWORD} `);
    });

    it.each([
      ["VIEWER_USERNAME", undefined],
      ["VIEWER_USERNAME", ""],
      ["VIEWER_USERNAME", "   "],
      ["VIEWER_PASSWORD", undefined],
      ["VIEWER_PASSWORD", ""],
      ["VIEWER_PASSWORD", "   "],
    ])("requires %s (%j) without echoing any secret", (name, value) => {
      enable();
      vi.stubEnv(name, value);

      expect(() => loadConfig()).toThrow(
        `Invalid value for environment variable ${name}: required when VIEWER_ENABLED is true`,
      );
      const messages = thrownMessages();
      expect(messages).not.toContain(USERNAME);
      expect(messages).not.toContain(PASSWORD);
    });

    it("rejects a username with a colon, which Basic authentication cannot carry", () => {
      enable();
      vi.stubEnv("VIEWER_USERNAME", `${USERNAME}:x`);

      expect(() => loadConfig()).toThrow(
        "Invalid value for environment variable VIEWER_USERNAME: must not contain a colon or a control character",
      );
      expect(thrownMessages()).not.toContain(USERNAME);
    });

    it.each(["VIEWER_USERNAME", "VIEWER_PASSWORD"])(
      "rejects a control character in %s without echoing it",
      (name) => {
        enable();
        vi.stubEnv(name, `${name === "VIEWER_USERNAME" ? USERNAME : PASSWORD}\n`);

        expect(() => loadConfig()).toThrow(/must not contain .*a control character/);
        const messages = thrownMessages();
        expect(messages).not.toContain(USERNAME);
        expect(messages).not.toContain(PASSWORD);
      },
    );

    it.each([
      ["VIEWER_PORT", "0"],
      ["VIEWER_PORT", "65536"],
      ["VIEWER_PORT", "abc"],
      ["VIEWER_MAX_BUFFERED_MESSAGES", "0"],
      ["VIEWER_MAX_BUFFERED_MESSAGES", "100001"],
      ["VIEWER_MAX_CLIENTS", "0"],
      ["VIEWER_MAX_CLIENTS", "1001"],
      ["VIEWER_HOST", "not a host!"],
      ["VIEWER_HOST", "127.0.0.1:9001"],
      ["VIEWER_CLIENT_IP_HEADER", "x real ip"],
      ["VIEWER_ENABLED", "yes"],
    ])("rejects %s=%j", (name, value) => {
      enable();
      vi.stubEnv(name, value);

      expect(() => loadConfig()).toThrow(`Invalid value for environment variable ${name}`);
      const messages = thrownMessages();
      expect(messages).not.toContain(USERNAME);
      expect(messages).not.toContain(PASSWORD);
    });

    it("requires a port other than the gateway's", () => {
      enable();
      vi.stubEnv("PORT", "9100");
      vi.stubEnv("VIEWER_PORT", "9100");

      expect(() => loadConfig()).toThrow(
        "Invalid value for environment variable VIEWER_PORT: must differ from PORT",
      );
    });

    it("rejects a gateway PORT equal to the default viewer port", () => {
      enable();
      vi.stubEnv("PORT", "9001");

      expect(() => loadConfig()).toThrow(
        "Invalid value for environment variable VIEWER_PORT: must differ from PORT",
      );
    });
  });
});
