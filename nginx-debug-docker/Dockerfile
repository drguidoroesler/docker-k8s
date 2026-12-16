# Build and run nginx from a local git checkout (https://github.com/nginx/nginx)
# with debug logging enabled.
#
#   docker build -t nginx-debug .
#   docker run --rm -p 8080:80 nginx-debug

############################
# Stage 1: build
############################
FROM debian:bookworm-slim AS build

RUN apt-get update \
 && apt-get install -y --no-install-recommends \
        build-essential \
        libpcre2-dev \
        zlib1g-dev \
        libssl-dev \
 && rm -rf /var/lib/apt/lists/*

WORKDIR /src
COPY . .

# --with-debug        enables the "debug" level for error_log
# -O0 -g              unoptimised build with symbols (usable with gdb)
RUN ./auto/configure \
        --prefix=/etc/nginx \
        --sbin-path=/usr/sbin/nginx \
        --conf-path=/etc/nginx/nginx.conf \
        --error-log-path=/dev/stderr \
        --http-log-path=/dev/stdout \
        --pid-path=/run/nginx.pid \
        --lock-path=/run/nginx.lock \
        --http-client-body-temp-path=/var/cache/nginx/client_temp \
        --http-proxy-temp-path=/var/cache/nginx/proxy_temp \
        --http-fastcgi-temp-path=/var/cache/nginx/fastcgi_temp \
        --http-uwsgi-temp-path=/var/cache/nginx/uwsgi_temp \
        --http-scgi-temp-path=/var/cache/nginx/scgi_temp \
        --user=nginx \
        --group=nginx \
        --with-debug \
        --with-threads \
        --with-file-aio \
        --with-http_ssl_module \
        --with-http_v2_module \
        --with-http_realip_module \
        --with-http_stub_status_module \
        --with-stream \
        --with-stream_ssl_module \
        --with-cc-opt='-O0 -g' \
 && make -j"$(nproc)" \
 && make install \
 && /usr/sbin/nginx -V

############################
# Stage 2: runtime
############################
FROM debian:bookworm-slim

RUN apt-get update \
 && apt-get install -y --no-install-recommends \
        libpcre2-8-0 \
        zlib1g \
        libssl3 \
        ca-certificates \
 && rm -rf /var/lib/apt/lists/* \
 && groupadd --system nginx \
 && useradd --system --gid nginx --no-create-home --shell /usr/sbin/nologin nginx \
 && mkdir -p /var/cache/nginx

COPY --from=build /usr/sbin/nginx /usr/sbin/nginx
COPY --from=build /etc/nginx /etc/nginx

# Turn on debug-level logging to stderr in the main config
RUN sed -i '/^#\?\s*error_log\s/d' /etc/nginx/nginx.conf \
 && sed -i '1i error_log  /dev/stderr debug;' /etc/nginx/nginx.conf \
 && /usr/sbin/nginx -t

EXPOSE 80

STOPSIGNAL SIGQUIT

# Run in the foreground so the container stays up
CMD ["nginx", "-g", "daemon off;"]
