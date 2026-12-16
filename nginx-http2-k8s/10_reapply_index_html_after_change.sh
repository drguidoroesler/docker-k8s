kubectl create configmap web-html --from-file=index.html -n default \
  --dry-run=client -o yaml | kubectl apply -f -
kubectl rollout restart deployment web
