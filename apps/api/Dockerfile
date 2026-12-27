# Dockerfile for Twiggy Django Backend
FROM python:3.11-slim

WORKDIR /app

# Install system dependencies
RUN apt-get update && apt-get install -y \
    libpq-dev \
    gcc \
    && rm -rf /var/lib/apt/lists/*

# Install Python dependencies
COPY requirements.txt .
RUN pip install --no-cache-dir -r requirements.txt

# Copy source code
COPY . .

# Collect static files for WhiteNoise
RUN python manage.py collectstatic --noinput

# Expose port (Render sets $PORT)
EXPOSE 8000

# Environment variables
ENV DJANGO_SETTINGS_MODULE=twiggy_api.settings
ENV PYTHONUNBUFFERED=1

# Run migrations, seed dataset, and start server on $PORT
CMD sh -c "python manage.py migrate && python seed_dataset.py && python manage.py runserver 0.0.0.0:$PORT"
