kubectl apply -f certificate.yaml
kubectl wait --for=condition=Ready certificate/web-tls --timeout=60s
kubectl get secret web-tls         # type kubernetes.io/tls
