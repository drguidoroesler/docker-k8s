docker run -d --name asm-debug-test \
	-v ./index.html:/usr/share/nginx/html/index.html \
	-v ./nginx-debug.conf:/etc/nginx/nginx.conf \
	-v ./log:/var/log/nginx \
	-v ./snippets:/etc/nginx/snippets \
	-v./etc/ssl:/etc/ssl \
	-p 8080:80 \
	-p 8443:443 guidoroesler/nginx-debug:20261214
