FROM alpine:3.20

RUN apk add --no-cache curl nginx nginx-mod-http-geoip2 \
    && mkdir -p /usr/share/GeoIP \
    && month="$(date -u +%Y-%m)" \
    && curl --fail --show-error --location --retry 3 \
      "https://download.db-ip.com/free/dbip-country-lite-${month}.mmdb.gz" \
      | gzip -d > /usr/share/GeoIP/dbip-country-lite.mmdb \
    && test -s /usr/share/GeoIP/dbip-country-lite.mmdb

COPY nginx.base.conf /etc/nginx/nginx.conf

# DB-IP Country Lite is provided under CC BY 4.0: https://db-ip.com/db/lite.php

CMD ["nginx", "-g", "daemon off;"]
