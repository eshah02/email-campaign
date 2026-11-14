$ErrorActionPreference='Stop'
$env:TEMP='D:\campaign-os\.tmp'
$env:TMP=$env:TEMP
$env:NODE_OPTIONS='--max-old-space-size=384'
$env:ENABLE_CAMPAIGN_SENDING='false'
$env:GOOGLE_GMAIL_SENDING_ENABLED='false'
$env:GOOGLE_GMAIL_TEST_MODE='true'
$env:ENABLE_POSTMASTER='false'
$env:ENABLE_ENGAGEMENT_TRACKING='false'
$env:ANALYTICS_DNS_RECHECK_ENABLED='false'
$env:ANALYTICS_AUTOMATIC_ENABLED='false'
$env:AUTOMATION_ENGINE_ENABLED='false'
$env:EXPERIMENT_ENGINE_ENABLED='false'
$env:APP_ORIGIN='http://localhost:3000'
$env:SMTP_CREDENTIAL_KEYS='{"v1":"BAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQ=","v2":"BQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQU="}'
$env:SMTP_ACTIVE_KEY_ID='v2'
$env:UNSUBSCRIBE_SIGNING_KEY='BgYGBgYGBgYGBgYGBgYGBgYGBgYGBgYGBgYGBgYGBgY='
$env:SENDING_PUBLIC_BASE_URL='http://localhost:3000'
$fixtures=@(
 @{Schema='campaignos_test_1794340828610';Script='serve-ui.cjs';Label='audience'},
 @{Schema='campaignos_test_1794415706188';Script='serve-google-ui.cjs';Label='google'},
 @{Schema='campaignos_test_1794421107078';Script='serve-analytics-ui.cjs';Label='analytics'},
 @{Schema='campaignos_test_1794505055249';Script='serve-automation-ui.cjs';Label='automation'},
 @{Schema='campaignos_test_1794560237037';Script='serve-experiments-ui.cjs';Label='experiments'}
)
$owned=@()
foreach($fixture in $fixtures){
 if($fixture.Schema -notmatch '^campaignos_test_\d+$'){throw 'Unsafe QA schema'}
 $env:TEST_SCHEMA=$fixture.Schema
 $child=Start-Process -FilePath node -ArgumentList ('test/'+$fixture.Script) -WorkingDirectory 'D:\campaign-os\backend' -WindowStyle Hidden -RedirectStandardOutput ('D:\campaign-os\.logs\m8-qa-'+$fixture.Label+'.log') -RedirectStandardError ('D:\campaign-os\.logs\m8-qa-'+$fixture.Label+'-error.log') -PassThru
 $owned+=@{Id=$child.Id;Label=$fixture.Label}
}
$child=Start-Process -FilePath node -ArgumentList 'node_modules/next/dist/bin/next','start','-p','3001' -WorkingDirectory 'D:\campaign-os\frontend' -WindowStyle Hidden -RedirectStandardOutput 'D:\campaign-os\.logs\m8-qa-frontend.log' -RedirectStandardError 'D:\campaign-os\.logs\m8-qa-frontend-error.log' -PassThru
$owned+=@{Id=$child.Id;Label='frontend'}
$owned | ConvertTo-Json | Set-Content -LiteralPath 'D:\campaign-os\.logs\m8-owned-qa-processes.json'
$owned | Format-Table
