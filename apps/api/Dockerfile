# Dockerfile for Twiggy Django Backend
FROM python:3.11-slim

WORKDIR /app

# Install system dependencies
RUN apt-get update && apt-get install -y \
    libpq-dev \
    gcc \
    && rm -rf /var/lib/apt/lists/*

# Install Python dependencies
COPY apps/api/requirements.txt .
RUN pip install --no-cache-dir -r requirements.txt

# Copy source code
COPY apps/api/ ./
COPY datasets/ ./datasets/
COPY prisma/ ./prisma/

# Expose port
EXPOSE 3001

# Environment variables
ENV DJANGO_SETTINGS_MODULE=twiggy_api.settings
ENV PYTHONUNBUFFERED=1

# Run migrations and start server
CMD sh -c "python manage.py migrate && python manage.py runserver 0.0.0.0:3001"
