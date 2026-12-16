kubectl apply -f deployment.yaml
kubectl rollout status deployment web      # waits until 3/3 are ready
