import dotenv from 'dotenv';
import { z } from 'zod';

dotenv.config();

const operatorUuid = '[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}';
const operatorIdentity = new RegExp('^' + operatorUuid + ':' + operatorUuid + '$', 'i');
const envSchema = z.object({
  DEPLOYMENT_OPERATORS: z.string().default('').transform(value => value.split(',').map(pair => pair.trim().toLowerCase()).filter(Boolean))
    .refine(pairs => pairs.every(pair => operatorIdentity.test(pair)), 'Use comma-separated tenant-UUID:user-UUID pairs.'),
  PORT: z.string().default('3001'),
  HOST: z.string().default('0.0.0.0'),
  NODE_ENV: z.enum(['development', 'production', 'test']).default('development'),
  DATABASE_URL: z.string(),
  REDIS_URL: z.string().default('redis://localhost:6379'),
  JWT_SECRET: z.string().min(32),
  JWT_ACCESS_EXPIRY: z.string().default('1h'),
  JWT_REFRESH_EXPIRY: z.string().default('7d'),
  // Bind refresh tokens to the device (User-Agent + client device id) that logged in.
  AUTH_DEVICE_BINDING: z.enum(['true', 'false']).default('false'),
  ENCRYPTION_KEY: z.string().min(32).optional(),
  LOG_LEVEL: z.enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace']).default('info'),
  // Email configuration
  SENDGRID_API_KEY: z.string().optional(),
  EMAIL_FROM: z.string().email().optional(),
  EMAIL_FROM_NAME: z.string().default('FireLater'),
  // Slack configuration
  SLACK_DEFAULT_WEBHOOK_URL: z.preprocess(value => value === '' ? undefined : value, z.string().url().optional()),
  // Microsoft Teams configuration
  TEAMS_DEFAULT_WEBHOOK_URL: z.preprocess(value => value === '' ? undefined : value, z.string().url().optional()),
  // S3/MinIO configuration
  S3_ENDPOINT: z.string().url().optional(),
  S3_PUBLIC_ENDPOINT: z.string().url().optional(),
  S3_REGION: z.string().default('us-east-1'),
  S3_BUCKET: z.string().optional(),
  S3_ACCESS_KEY: z.string().optional(),
  S3_SECRET_KEY: z.string().optional(),
  S3_FORCE_PATH_STYLE: z.string().default('false'),
  // CORS configuration
  CORS_ORIGIN: z.string().default('http://localhost:3000'),
});

const parsed = envSchema.safeParse(process.env);

if (!parsed.success) {
  console.error('Invalid environment variables:', parsed.error.flatten().fieldErrors);
  process.exit(1);
}

export const config = {
  deploymentOperators: parsed.data.DEPLOYMENT_OPERATORS,
  port: parseInt(parsed.data.PORT, 10),
  host: parsed.data.HOST,
  nodeEnv: parsed.data.NODE_ENV,
  isDev: parsed.data.NODE_ENV === 'development',
  isProd: parsed.data.NODE_ENV === 'production',
  database: {
    url: parsed.data.DATABASE_URL,
  },
  redis: {
    url: parsed.data.REDIS_URL,
  },
  jwt: {
    secret: parsed.data.JWT_SECRET,
    accessExpiry: parsed.data.JWT_ACCESS_EXPIRY,
    refreshExpiry: parsed.data.JWT_REFRESH_EXPIRY,
    deviceBinding: parsed.data.AUTH_DEVICE_BINDING === 'true',
  },
  encryption: {
    key: parsed.data.ENCRYPTION_KEY,
  },
  logging: {
    level: parsed.data.LOG_LEVEL,
  },
  email: {
    sendgridApiKey: parsed.data.SENDGRID_API_KEY,
    from: parsed.data.EMAIL_FROM,
    fromName: parsed.data.EMAIL_FROM_NAME,
  },
  slack: {
    defaultWebhookUrl: parsed.data.SLACK_DEFAULT_WEBHOOK_URL,
  },
  teams: {
    defaultWebhookUrl: parsed.data.TEAMS_DEFAULT_WEBHOOK_URL,
  },
  s3: {
    endpoint: parsed.data.S3_ENDPOINT,
    publicEndpoint: parsed.data.S3_PUBLIC_ENDPOINT,
    region: parsed.data.S3_REGION,
    bucket: parsed.data.S3_BUCKET,
    accessKey: parsed.data.S3_ACCESS_KEY,
    secretKey: parsed.data.S3_SECRET_KEY,
    forcePathStyle: parsed.data.S3_FORCE_PATH_STYLE === 'true',
  },
  cors: {
    origin: parsed.data.CORS_ORIGIN,
  },
} as const;
