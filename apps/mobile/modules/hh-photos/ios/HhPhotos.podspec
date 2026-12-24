Pod::Spec.new do |s|
  s.name           = 'HhPhotos'
  s.version        = '1.0.0'
  s.summary        = 'Save chat images to Photos with add-only access'
  s.license        = 'MIT'
  s.author         = 'hi harness'
  s.homepage       = 'https://github.com/hi-harness/hi-harness'
  s.platforms      = { :ios => '15.1' }
  s.swift_version  = '5.9'
  s.source         = { git: '' }
  s.static_framework = true
  s.dependency 'ExpoModulesCore'
  s.frameworks = 'Photos', 'ImageIO'
  s.pod_target_xcconfig = { 'DEFINES_MODULE' => 'YES' }
  s.source_files = '**/*.swift'
end
