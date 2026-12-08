FROM python:3.12-slim
WORKDIR /app
COPY requirements.txt .
RUN pip install --no-cache-dir -r requirements.txt
COPY . .
RUN useradd --uid 10001 --create-home delivery && mkdir -p /var/lib/delivery-count && chown delivery:delivery /var/lib/delivery-count
ENV PYTHONUNBUFFERED=1 DELIVERY_CLOUD_MODE=1 DELIVERY_DATA_DIR=/var/lib/delivery-count DELIVERY_BACKUP_INTERVAL_DAYS=4 PORT=8765
USER delivery
EXPOSE 8765
CMD ["python", "server.py"]
