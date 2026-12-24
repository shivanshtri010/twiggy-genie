# Dockerfile for Twiggy API
FROM node:20-alpine

WORKDIR /app

# Install dependencies
COPY package.json package-lock.json ./
RUN npm ci

# Install Prisma CLI globally for migrations
RUN npm install -g prisma

# Copy source code
COPY apps/api ./apps/api
COPY packages/shared ./packages/shared
COPY prisma ./prisma
COPY tsconfig.json ./

# Generate Prisma client
RUN npx prisma generate

# Build TypeScript
RUN npx tsc -p apps/api/tsconfig.json --outDir dist

# Expose port
EXPOSE 3001

# Start server
CMD ["node", "dist/apps/api/src/index.js"]
