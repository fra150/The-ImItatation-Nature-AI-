# syntax=docker/dockerfile:1
# Frontend React/Vite — build statico servito da nginx (profilo compose "ui").

FROM node:26-bookworm-slim AS build
WORKDIR /app

COPY package.json package-lock.json ./
RUN npm ci && npm cache clean --force

COPY index.html vite.config.js ./
COPY public ./public
COPY src ./src

# L'API viene chiamata direttamente dal browser (CORS abilitato lato backend).
# In produzione impostare l'URL pubblico del backend, es.
#   docker compose --profile ui build --build-arg VITE_API_URL=https://api.example.com
ARG VITE_API_URL=http://localhost:3001
ARG VITE_CSRF_COOKIE_NAME=csrf_token
ARG VITE_CSRF_HEADER_NAME=X-CSRF-Token
ENV VITE_API_URL=$VITE_API_URL
RUN npm run build


FROM nginx:1.27-alpine AS runtime
RUN mkdir -p /etc/nginx/snippets
COPY nginx.conf /etc/nginx/conf.d/default.conf
COPY nginx-security-headers.conf /etc/nginx/snippets/security-headers.conf
COPY --from=build /app/dist /usr/share/nginx/html

EXPOSE 80
HEALTHCHECK --interval=30s --timeout=5s --retries=3 \
    CMD wget -q -O /dev/null http://127.0.0.1/health || exit 1

CMD ["nginx", "-g", "daemon off;"]
