# Playwright test image with Chromium, ffmpeg, and project dependencies
# Build: docker build -t <ecr-url>/pw-tests:<tag> .
# Pin @playwright/test version in package.json and match the browser build here

# Base image with Chromium and system dependencies
# Use the official Playwright image that matches the pinned @playwright/test version
ARG PLAYWRIGHT_VERSION=v1.47.0-focal
FROM mcr.microsoft.com/playwright:${PLAYWRIGHT_VERSION}

# Install ffmpeg for video processing
USER root
RUN apt-get update && apt-get install -y --no-install-recommends \
    ffmpeg \
    && rm -rf /var/lib/apt/lists/*

# Create non-root user for security
ARG USER=pwuser
ARG UID=1000
ARG GID=1000
RUN groupadd -g ${GID} ${USER} && \
    useradd -m -u ${UID} -g ${GID} -s /bin/bash ${USER}

# Set working directory
WORKDIR /work

# Copy package files first for better layer caching
COPY package*.json ./

# Install project dependencies (including @playwright/test)
RUN npm ci --omit=dev

# Copy project source (tests, playwright.config.ts, etc.)
COPY . .

# Ensure pwuser owns the work directory
RUN chown -R ${USER}:${USER} /work

# Switch to non-root user
USER ${USER}

# Default command (Jenkins overrides with sleep infinity)
CMD ["npx", "playwright", "test"]