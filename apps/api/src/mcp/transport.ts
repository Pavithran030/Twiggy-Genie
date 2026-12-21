import type { RequestHandler } from "express";
import {
  hostHeaderValidation,
  originValidation,
  requireBearerAuth,
  type OAuthTokenVerifier
} from "@modelcontextprotocol/express";
import { toNodeHandler } from "@modelcontextprotocol/node";
import {
  createMcpHandler,
  OAuthError,
  OAuthErrorCode,
  type AuthInfo
} from "@modelcontextprotocol/server";
import type { TwiggyDb } from "@twiggy/db";
import type { AppConfig } from "../config.js";
import { authenticateRawToken } from "../auth/service.js";
import type { AppLogger } from "../observability/logger.js";
import { buildTwiggyMcpServer } from "./server.js";

export function createMcpExpressMiddlewares(
  db: TwiggyDb,
  config: AppConfig,
  logger: AppLogger,
  clockNow?: () => Date
): RequestHandler[] {
  const mcpUrl = new URL(config.mcpUrl);
  const allowedHosts = new Set([
    ...config.allowedHosts,
    "localhost",
    "127.0.0.1",
    "[::1]",
    mcpUrl.hostname
  ]);
  const appOriginHost = (() => {
    try {
      return new URL(config.appOrigin).hostname;
    } catch {
      return null;
    }
  })();
  const allowedOrigins = new Set([...allowedHosts]);
  if (appOriginHost) allowedOrigins.add(appOriginHost);

  const verifier: OAuthTokenVerifier = {
    async verifyAccessToken(token: string): Promise<AuthInfo> {
      try {
        const user = await authenticateRawToken(db, token, "mcp");
        return {
          token,
          clientId: user.tokenKind,
          scopes: user.scopes,
          expiresAt: Math.floor(user.tokenExpiresAt.getTime() / 1000),
          extra: {
            userId: user.userId,
            isEvalUser: user.isEvalUser,
            tokenHash: user.tokenHash
          }
        };
      } catch {
        throw new OAuthError(
          OAuthErrorCode.InvalidToken,
          "Invalid, expired, revoked, or insufficient-scope bearer token."
        );
      }
    }
  };

  const handler = createMcpHandler(
    ({ authInfo }) => buildTwiggyMcpServer({ db, config, clockNow }, authInfo),
    {
      onerror: (err) => {
        logger.error({ err: String(err) }, "mcp handler error");
      }
    }
  );
  const nodeHandler = toNodeHandler(handler, {
    maxRequestBodySize: 512 * 1024,
    onerror: (err) => {
      logger.error({ err: String(err) }, "mcp node adapter error");
    }
  });

  const requireAuth = requireBearerAuth({
    verifier,
    requiredScopes: []
  });

  const dispatch: RequestHandler = (req, res) => {
    void nodeHandler(req, res, req.body);
  };

  return [
    hostHeaderValidation([...allowedHosts]),
    originValidation([...allowedOrigins]),
    requireAuth,
    dispatch
  ];
}
