kubectl apply -f nginx-configmap.yaml
kubectl rollout restart deployment web
