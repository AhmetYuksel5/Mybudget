#!/usr/bin/env bash
# GitHub Actions'ın anahtarsız (Workload Identity Federation) Firebase yayını için tek seferlik kurulum.
# Cloud Shell'de çalıştırılır. Tekrar çalıştırmak zararsızdır.
P=my-budget-0000
PN=545205215647
SA=github-deploy@$P.iam.gserviceaccount.com
R=AhmetYuksel5/Mybudget

gcloud services enable iamcredentials.googleapis.com sts.googleapis.com iam.googleapis.com cloudresourcemanager.googleapis.com --project "$P" -q && echo "API_OK"
gcloud iam service-accounts describe "$SA" --project "$P" >/dev/null 2>&1 || \
  gcloud iam service-accounts create github-deploy --display-name="GitHub deploy (My Budget)" --project "$P" -q
for r in roles/firebase.admin roles/serviceusage.serviceUsageConsumer; do
  gcloud projects add-iam-policy-binding "$P" --member="serviceAccount:$SA" --role="$r" --condition=None -q >/dev/null && echo "ROL_OK $r"
done
gcloud iam workload-identity-pools describe github --location=global --project "$P" >/dev/null 2>&1 || \
  gcloud iam workload-identity-pools create github --location=global --project "$P" --display-name=GitHub -q
gcloud iam workload-identity-pools providers describe github --location=global --workload-identity-pool=github --project "$P" >/dev/null 2>&1 || \
  gcloud iam workload-identity-pools providers create-oidc github --location=global --workload-identity-pool=github --project "$P" \
    --issuer-uri=https://token.actions.githubusercontent.com \
    --attribute-mapping="google.subject=assertion.sub,attribute.repository=assertion.repository" \
    --attribute-condition="assertion.repository=='$R'" -q
gcloud iam service-accounts add-iam-policy-binding "$SA" --project "$P" --role=roles/iam.workloadIdentityUser \
  --member="principalSet://iam.googleapis.com/projects/$PN/locations/global/workloadIdentityPools/github/attribute.repository/$R" -q >/dev/null && echo "WIF_OK"
gcloud iam workload-identity-pools providers describe github --location=global --workload-identity-pool=github --project "$P" --format="value(name,state)"
