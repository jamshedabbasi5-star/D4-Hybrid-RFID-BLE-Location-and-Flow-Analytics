FROM python:3.11-slim

WORKDIR /app
RUN apt-get update && apt-get install -y --no-install-recommends curl && rm -rf /var/lib/apt/lists/*

COPY requirements.txt .
RUN pip install --no-cache-dir -r requirements.txt

COPY service.py .
EXPOSE 8010
CMD ["uvicorn", "service:app", "--host", "0.0.0.0", "--port", "8010"]
