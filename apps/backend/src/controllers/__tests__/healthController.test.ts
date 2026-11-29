import type { Request, Response } from 'express';

// Mock instrument module before anything else
jest.mock('../../instrument', () => ({
  Sentry: {
    init: jest.fn(),
    addBreadcrumb: jest.fn(),
    captureException: jest.fn(),
    setUser: jest.fn(),
    setupExpressErrorHandler: jest.fn((app) => app),
  },
}));

jest.mock('@sentry/node', () => ({
  init: jest.fn(),
  addBreadcrumb: jest.fn(),
  captureException: jest.fn(),
  setUser: jest.fn(),
  setupExpressErrorHandler: jest.fn((app) => app),
}));

const mockVerifyConnection = jest.fn();
jest.mock('../../database/prisma', () => ({
  verifyConnection: () => mockVerifyConnection(),
  prisma: {},
}));

// nodeEnv is mutated per test, so the config object has to be a live reference
// rather than a frozen snapshot.
const mockConfig = { server: { nodeEnv: 'development', port: 3001 } };
jest.mock('../../config/unifiedConfig', () => ({
  config: mockConfig,
}));

import { HealthController } from '../HealthController';

describe('HealthController', () => {
  const buildResponse = () => {
    const res = {
      statusCode: 0,
      body: undefined as unknown,
    };
    const mock = {
      status(code: number) {
        res.statusCode = code;
        return this;
      },
      json(payload: unknown) {
        res.body = payload;
        return this;
      },
    };
    return { res, mock: mock as unknown as Response };
  };

  const controller = new HealthController();
  const req = {} as Request;

  beforeEach(() => {
    jest.clearAllMocks();
    mockConfig.server.nodeEnv = 'development';
  });

  describe('when the database is reachable', () => {
    it('reports healthy with 200', async () => {
      mockVerifyConnection.mockResolvedValue({ connected: true });
      const { res, mock } = buildResponse();

      await controller.check(req, mock);

      expect(res.statusCode).toBe(200);
      const data = (res.body as { data: Record<string, unknown> }).data;
      expect(data.status).toBe('healthy');
      expect(data.database).toBe('connected');
    });
  });

  describe('when the database is unreachable', () => {
    // The driver message names the database host, and /api/health is public
    // and unauthenticated, so it must not travel in production. Monitoring
    // keys off `database`, which stays present either way.
    const driverError = "Can't reach database server at db.example.supabase.co:5432";

    it('responds 503 with database disconnected rather than hanging', async () => {
      mockVerifyConnection.mockResolvedValue({ connected: false, error: driverError });
      const { res, mock } = buildResponse();

      await controller.check(req, mock);

      expect(res.statusCode).toBe(503);
      const data = (res.body as { data: Record<string, unknown> }).data;
      expect(data.status).toBe('degraded');
      expect(data.database).toBe('disconnected');
    });

    it('omits the driver error in production', async () => {
      mockConfig.server.nodeEnv = 'production';
      mockVerifyConnection.mockResolvedValue({ connected: false, error: driverError });
      const { res, mock } = buildResponse();

      await controller.check(req, mock);

      const data = (res.body as { data: Record<string, unknown> }).data;
      expect(data).not.toHaveProperty('error');
      expect(JSON.stringify(data)).not.toContain('supabase.co');
      // Still enough for the uptime workflow to alert on.
      expect(data.database).toBe('disconnected');
    });

    it('keeps the driver error outside production for debugging', async () => {
      mockConfig.server.nodeEnv = 'development';
      mockVerifyConnection.mockResolvedValue({ connected: false, error: driverError });
      const { res, mock } = buildResponse();

      await controller.check(req, mock);

      const data = (res.body as { data: Record<string, unknown> }).data;
      expect(data.error).toBe(driverError);
    });
  });
});
