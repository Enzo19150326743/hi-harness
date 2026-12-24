Pod::Spec.new do |s|
  s.name           = 'HhDictation'
  s.version        = '1.0.0'
  s.summary        = 'Apple Speech dictation for the chat composer'
  s.license        = 'MIT'
  s.author         = 'hi harness'
  s.homepage       = 'https://github.com/hi-harness/hi-harness'
  s.platforms      = { :ios => '15.1' }
  s.swift_version  = '5.9'
  s.source         = { git: '' }
  s.static_framework = true
  s.dependency 'ExpoModulesCore'
  s.frameworks = 'AVFoundation', 'Speech', 'Accelerate'
  s.pod_target_xcconfig = { 'DEFINES_MODULE' => 'YES' }
  s.source_files = '**/*.swift'
end
