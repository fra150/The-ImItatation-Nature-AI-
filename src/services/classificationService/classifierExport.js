// Import the Google Earth Engine library
const ee = require('@google/earthengine');

const exportClassifier = (classifier, assetId) => {
  return ee.batch.Export.classifier.toAsset(classifier, 'Saved-classifier', assetId);
};

module.exports = {
  exportClassifier,
};
