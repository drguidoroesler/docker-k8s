kubectl apply -f service.yaml
kubectl get endpoints web          # should list 3 pod IPs
