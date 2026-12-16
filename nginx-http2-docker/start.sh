docker run -d --name asm-test -v ./nginx.conf:/etc/nginx/nginx.conf -v ./snippets:/etc/nginx/snippets -v./etc/ssl:/etc/ssl -p 8080:80 -p 8443:443 guidoroesler/nginx-test:x86_64
