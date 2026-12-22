# Build stage
FROM node:24-alpine AS builder

WORKDIR /app

# Copy package files
COPY package*.json ./

# Install dependencies
RUN npm ci

# Copy source code
COPY tsconfig.json ./
COPY src ./src

# Build TypeScript
RUN npm run build

# Production stage
FROM node:24-alpine AS production

WORKDIR /app

# Render paged report HTML with system fonts under Docker's default permissions.
RUN apk add --no-cache wget weasyprint font-noto font-noto-cjk
ENV REPORT_PDF_RENDERER=weasyprint

# Create non-root user
RUN addgroup -g 1001 -S nodejs && \
    adduser -S firelater -u 1001

# Copy package files
COPY package*.json ./

# Install production dependencies only
RUN npm ci --omit=dev && npm cache clean --force

# Copy built files from builder
COPY --from=builder /app/dist ./dist

# Local attachment fallback is the only application directory written at runtime.
RUN mkdir -p uploads && chown firelater:nodejs uploads

# Switch to non-root user
USER firelater

# Environment variables
ENV NODE_ENV=production
ENV PORT=3001
ENV HOST=0.0.0.0

# Expose port
EXPOSE 3001

# Health check
HEALTHCHECK --interval=30s --timeout=10s --start-period=5s --retries=3 \
  CMD wget --no-verbose --tries=1 --spider http://localhost:3001/health || exit 1

# Start the application
CMD ["node", "dist/index.js"]
