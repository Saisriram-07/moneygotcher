FROM node:18-alpine
WORKDIR /app

# Install only production dependencies by default for smaller build
COPY package.json package-lock.json* ./
RUN npm ci --only=production || npm install --production

# Copy app source
COPY . .

ENV NODE_ENV=production
EXPOSE 3000
CMD ["node", "server.js"]
