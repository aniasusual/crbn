FROM oven/bun:1.2-debian

WORKDIR /app

# Copy pi-harness workspace and gateway service (zero modifications to pi-harness)
COPY pi-harness ./pi-harness
COPY frontend/scripts ./frontend/scripts
COPY backend/package.json backend/bun.lock* ./backend/
COPY gateway ./gateway

RUN cd backend && bun install && cd ../gateway && bun install

ENV CRBN_GATEWAY_HOST=0.0.0.0
ENV CRBN_GATEWAY_PORT=8090
ENV CRBN_GATEWAY_DATA_DIR=/data

VOLUME ["/data"]
EXPOSE 8090

HEALTHCHECK --interval=10s --timeout=5s --retries=5 \
  CMD bun -e "fetch('http://127.0.0.1:8090/healthz').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"

CMD ["bun", "run", "/app/gateway/src/server.ts"]
