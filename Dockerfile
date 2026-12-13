FROM python:3.12-slim

ENV PYTHONDONTWRITEBYTECODE=1 \
    PYTHONUNBUFFERED=1 \
    PORT=8765

WORKDIR /app

COPY requirements.txt .
RUN pip install --no-cache-dir -r requirements.txt

COPY server.py openrouter.py content.py listening.py listening_catalog.json ./
COPY public ./public

EXPOSE 8765

CMD ["sh", "-c", "uvicorn server:app --host 0.0.0.0 --port ${PORT:-8765} --proxy-headers --forwarded-allow-ips='*' --no-access-log"]
