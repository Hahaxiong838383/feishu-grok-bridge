            add_header Cache-Control no-store always;
            add_header Referrer-Policy no-referrer always;
            add_header X-Content-Type-Options nosniff always;
            add_header Content-Security-Policy "default-src 'none'; style-src 'unsafe-inline'; script-src 'sha256-mH3S0npNXJ9bT3tKlvBJ68ahntizp762G3czyeyVAho='; frame-ancestors https://ai.kidshub.cn; form-action 'self'; base-uri 'none'" always;
