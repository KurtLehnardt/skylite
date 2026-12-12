Pod::Spec.new do |s|
  s.name           = 'OpenSlateTextRecognition'
  s.version        = '1.0.0'
  s.summary        = 'On-device text recognition for OpenSlate (Apple Vision)'
  s.description    = 'Reads the text in a photo with Apple Vision VNRecognizeTextRequest. Runs on the device only; makes no network request.'
  s.license        = { :type => 'MIT' }
  s.author         = 'OpenSlate'
  s.homepage       = 'https://github.com/KurtLehnardt/OpenSlate'
  s.platforms      = { :ios => '15.1' }
  s.swift_version  = '5.9'
  s.source         = { git: 'https://github.com/KurtLehnardt/OpenSlate.git' }
  s.static_framework = true

  s.dependency 'ExpoModulesCore'

  # Swift/Objective-C compatibility
  s.pod_target_xcconfig = {
    'DEFINES_MODULE' => 'YES',
    'SWIFT_COMPILATION_MODE' => 'wholemodule'
  }

  s.source_files = "**/*.{h,m,swift}"
end
