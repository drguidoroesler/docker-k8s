kubectl apply -f certificate.yaml
kubectl wait --for=condition=Ready certificate/web-tls --timeout=60s
kubectl rollout restart deployment web     # pods pick up the new cert
