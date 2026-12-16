kubectl apply -f nginx-configmap.yaml

# run this in the folder containing the index.html from earlier
kubectl create configmap web-html --from-file=index.html -n default

kubectl get configmap web-nginx-conf web-html
